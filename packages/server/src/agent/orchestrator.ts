import crypto from 'node:crypto';
import type {
  AskUserPrompt,
  ChatMessage,
  ChatStreamEvent,
  McpServerInfo,
  NoteCategory,
  ToolCallTrace,
} from '@by-assistant/shared';
import { getAgentRuntimeConfig, getCopilotConfig, parseModelSelection } from '../env.js';
import type { McpManager } from '../mcp/manager.js';
import type { DataStore } from '../store/dataStore.js';
import type { ApprovalManager } from './approvalManager.js';
import { runCopilotCliTurn } from './copilot.js';
import {
  callLiteLLMChatStream,
  type OpenAIChatMessage,
  type OpenAIToolSchema,
} from './litellm.js';
import { buildSystemPrompt } from './promptBuilder.js';

const MAX_TOOL_OUTPUT_CHARS = 30_000;
const MAX_PERSISTED_TOOL_RESULT_CHARS = 16_000;

const VIRTUAL_TOOLS: OpenAIToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'assistant__ask_user',
      description:
        'Kritik bir bilgi eksik, belirsiz veya birden fazla seçenek varsa kullanıcıya net bir soru sorar ve cevabını bekler.',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'Kullanıcıya sorulacak açık ve net soru',
          },
          context: {
            type: 'string',
            description: 'Sorunun neden sorulduğuna dair kısa bağlam',
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: 'Kullanıcının tek tıkla seçebileceği kısa seçenekler (opsiyonel)',
          },
        },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'assistant__search_notes',
      description:
        'Kullanıcı ve asistan tarafından kaydedilmiş kalıcı bilgi notlarını kategori, anahtar kelime veya etikete göre arar (read).',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['local_git', 'jira', 'apigw', 'confluence', 'outlook', 'services', 'general'],
            description: 'Opsiyonel kategori filtresi',
          },
          query: { type: 'string', description: 'Başlık/içerik/etikette aranacak kelime' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Opsiyonel etiket filtresi',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'assistant__save_note',
      description:
        'Sohbette öğrenilen kalıcı bilgileri, servis/repo/board eşleşmelerini veya kuralları düzenli Markdown formatında kategorili Notlar hafızasına kaydeder veya mevcut notu günceller.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Kısa ve açıklayıcı not başlığı' },
          category: {
            type: 'string',
            enum: ['local_git', 'jira', 'apigw', 'confluence', 'outlook', 'services', 'general'],
            description: 'Not kategorisi',
          },
          content: {
            type: 'string',
            description: 'Düzenli Markdown formatında not içeriği (örn: - **Anahtar**: Değer)',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Arama kolaylığı için kısa etiketler (örn: ["payment-api", "prod"])',
          },
          mode: {
            type: 'string',
            enum: ['replace', 'append'],
            description: 'Aynı not güncelleniyorsa replace (değiştir) veya append (sonuna ekle)',
          },
          note_id: {
            type: 'string',
            description: 'Var olan belirli bir notu güncellemek için not ID si',
          },
          pinned: {
            type: 'boolean',
            description: 'Her sohbette mutlaka tam bağlama dahil edilmesi gereken kritik kural ise true',
          },
        },
        required: ['title', 'category', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'assistant__delete_note',
      description: 'Artık geçersiz veya yanlış olan bir kalıcı notu ID si ile siler (write).',
      parameters: {
        type: 'object',
        properties: {
          note_id: { type: 'string', description: 'Silinecek notun ID si' },
        },
        required: ['note_id'],
      },
    },
  },
];

function safeParseJson(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { raw };
  } catch {
    return { raw };
  }
}

function truncateToolOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n\n... [Çıktı ${MAX_TOOL_OUTPUT_CHARS} karakter sınırında kırpıldı]`;
}

function truncatePersistedToolResult(text?: string): string | undefined {
  if (!text || text.length <= MAX_PERSISTED_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_PERSISTED_TOOL_RESULT_CHARS)}\n\n... [Kayıt boyutu için ${MAX_PERSISTED_TOOL_RESULT_CHARS} karakterde kısaltıldı]`;
}

function compactMiddle(text: string, headChars: number, tailChars: number, label: string): string {
  return `${text.slice(0, headChars)}\n... [${label}: ${text.length} karakter] ...\n${text.slice(-tailChars)}`;
}

export function buildBoundedHistoryMessages(
  messages: ChatMessage[],
  options?: {
    maxMessages?: number;
    maxTotalChars?: number;
    maxOlderMessageChars?: number;
  },
): { messages: OpenAIChatMessage[]; omittedCount: number } {
  const maxMessages = options?.maxMessages ?? 24;
  const maxTotalChars = options?.maxTotalChars ?? 48_000;
  const maxOlderMessageChars = options?.maxOlderMessageChars ?? 4_000;

  if (messages.length === 0) {
    return { messages: [], omittedCount: 0 };
  }

  const formatted: OpenAIChatMessage[] = [];
  let usedChars = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (formatted.length >= maxMessages) break;

    const m = messages[i];
    const isNewest = i === messages.length - 1;
    const ageFromEnd = messages.length - 1 - i;
    let content = m.askUser
      ? `${m.content ? `${m.content}\n\n` : ''}[Kullanıcıya sorulan soru: ${m.askUser.question}]`
      : m.content;

    if (ageFromEnd >= 4 && content.length > maxOlderMessageChars) {
      content = compactMiddle(content, 2_600, 1_000, 'eski mesaj kısaltıldı');
    }

    if (isNewest) {
      if (content.length > maxTotalChars) {
        content = `${content.slice(0, maxTotalChars)}\n... [mesaj boyutu sınırı nedeniyle kısaltıldı]`;
      }
      formatted.push({ role: m.role, content });
      usedChars += content.length;
      continue;
    }

    if (usedChars + content.length > maxTotalChars) {
      break;
    }
    formatted.push({ role: m.role, content });
    usedChars += content.length;
  }

  formatted.reverse();
  return {
    messages: formatted,
    omittedCount: Math.max(0, messages.length - formatted.length),
  };
}

export function compactToolMessagesForIteration(
  messages: OpenAIChatMessage[],
  keepRecentToolMessages = 4,
  maxOldToolChars = 3_500,
): OpenAIChatMessage[] {
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i].role === 'tool') {
      toolIndices.push(i);
    }
  }
  if (toolIndices.length <= keepRecentToolMessages) {
    return messages;
  }

  const compactableCutoff = toolIndices[toolIndices.length - keepRecentToolMessages];
  let changed = false;
  const out = messages.map((msg, idx) => {
    if (
      idx < compactableCutoff &&
      msg.role === 'tool' &&
      msg.content.length > maxOldToolChars
    ) {
      changed = true;
      return {
        ...msg,
        content: compactMiddle(
          msg.content,
          2_400,
          800,
          'önceki adım araç çıktısı kısaltıldı; orijinal',
        ),
      };
    }
    return msg;
  });
  return changed ? out : messages;
}

export class AgentOrchestrator {
  private readonly activeRuns = new Map<string, AbortController>();
  private cachedToolSchemasKey = '';
  private cachedToolSchemas: OpenAIToolSchema[] = [];

  constructor(
    private readonly dataStore: DataStore,
    private readonly mcpManager: McpManager,
    private readonly approvalManager: ApprovalManager,
  ) {}

  cancelRun(runId: string): boolean {
    const controller = this.activeRuns.get(runId);
    this.approvalManager.cancelRunApprovals(runId, 'Kullanıcı isteği iptal etti.');
    if (!controller) return false;
    controller.abort();
    return true;
  }

  private buildToolSchemas(serversInfo: McpServerInfo[]): OpenAIToolSchema[] {
    const readyServerIds = serversInfo
      .filter((s) => s.enabled && s.availableForActiveProvider && s.status === 'connected')
      .map((s) => s.id)
      .sort();
    const cacheKey = `${this.mcpManager.getToolVersion()}:${readyServerIds.join(',')}`;
    if (this.cachedToolSchemasKey === cacheKey) {
      return this.cachedToolSchemas;
    }

    const readySet = new Set(readyServerIds);
    const mcpTools: OpenAIToolSchema[] = this.mcpManager
      .getAllTools()
      .filter((t) => readySet.has(t.serverId))
      .map((t) => ({
        type: 'function',
        function: {
          name: t.fullName,
          description: `[${t.serverLabel}] ${t.description}`,
          parameters: t.inputSchema,
        },
      }));
    const schemas = [...VIRTUAL_TOOLS, ...mcpTools];
    this.cachedToolSchemasKey = cacheKey;
    this.cachedToolSchemas = schemas;
    return schemas;
  }

  private isParallelSafeReadTool(fullName: string): boolean {
    if (fullName === 'assistant__search_notes') return true;
    const regTool = this.mcpManager.getTool(fullName);
    return Boolean(regTool && regTool.risk === 'read');
  }

  async runChatTurn(params: {
    conversationId: string;
    userMessage: string;
    model?: string;
    editFromMessageId?: string;
    editFromIndex?: number;
    emit: (event: ChatStreamEvent) => void;
  }): Promise<void> {
    const runId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();
    const abortController = new AbortController();
    this.activeRuns.set(runId, abortController);

    const emit = params.emit;
    const toolCallsTrace: ToolCallTrace[] = [];
    let accumulatedText = '';
    let accumulatedThinking = '';
    let thinkingStartedAt: number | null = null;
    let thinkingDurationMs = 0;
    let askUserPrompt: AskUserPrompt | undefined;

    const appendThinkingBlock = (block: string) => {
      const cleaned = block.trim();
      if (!cleaned) return;
      accumulatedThinking = accumulatedThinking.trim()
        ? `${accumulatedThinking.trim()}\n\n${cleaned}`
        : cleaned;
    };

    try {
      if (params.editFromMessageId || params.editFromIndex !== undefined) {
        await this.dataStore.truncateMessagesFrom(params.conversationId, {
          messageId: params.editFromMessageId,
          messageIndex: params.editFromIndex,
        });
      }

      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: params.userMessage,
        createdAt: new Date().toISOString(),
      };
      const conversation = await this.dataStore.appendMessage(
        params.conversationId,
        userMsg,
        params.userMessage,
      );

      emit({
        type: 'run_started',
        runId,
        conversationId: conversation.id,
        messageId: assistantMsgId,
      });

      const settings = this.dataStore.getSettings();
      const activeModel = (params.model ?? settings.activeModel).trim() || settings.activeModel;
      const { provider, model: resolvedModel } = parseModelSelection(activeModel);

      const allServerIds = this.mcpManager.getServersInfo().map((s) => s.id);
      const copilotAllowedSet = new Set(
        this.dataStore.getCopilotAllowedMcps(allServerIds),
      );
      const serversInfo = this.mcpManager.getServersInfo({
        activeProvider: provider,
        copilotAllowedIds: copilotAllowedSet,
      });

      const recentConversationText = conversation.messages
        .slice(-6)
        .map((m) => m.content)
        .join('\n');
      const systemPrompt = buildSystemPrompt(
        settings,
        this.dataStore.getActiveNotes(),
        serversInfo,
        recentConversationText,
      );

      if (provider === 'copilot') {
        const copilotMcps = this.mcpManager.getCopilotServerDefinitions(copilotAllowedSet);
        const copilotHistory = conversation.messages.map((m) => ({
          role: m.role,
          content: m.askUser
            ? `${m.content ? `${m.content}\n\n` : ''}[Kullanıcıya sorulan soru: ${m.askUser.question}]`
            : m.content,
        }));
        const copilotCfg = getCopilotConfig();
        const initialAllowAll = settings.approvalMode === 'auto' || copilotCfg.allowAllPermissions;
        const forwardCopilotEvent = (evt: ChatStreamEvent) => {
          if (evt.type === 'text_delta') {
            accumulatedText += evt.delta;
          }
          emit(evt);
        };

        const firstRes = await runCopilotCliTurn({
          model: resolvedModel,
          systemPrompt,
          history: copilotHistory,
          mcpDefinitions: copilotMcps,
          allowAll: initialAllowAll,
          bufferText: !initialAllowAll,
          signal: abortController.signal,
          emit: forwardCopilotEvent,
        });
        toolCallsTrace.push(...firstRes.toolCalls);

        if (!initialAllowAll && firstRes.permissionDenied) {
          const approvalId = crypto.randomUUID();
          const startedAtMs = Date.now();
          const approvalTrace: ToolCallTrace = {
            id: crypto.randomUUID(),
            serverId: 'copilot',
            serverLabel: 'GitHub Copilot CLI',
            toolName: 'approve_copilot_permissions',
            risk: 'write',
            args: {
              model: resolvedModel,
              izinler: ['--allow-all-tools', '--allow-all-paths', '--allow-all-urls'],
              neden:
                firstRes.permissionDeniedReason ??
                'Copilot CLI araç, dosya yolu veya URL erişimi için onay istiyor.',
              ...(firstRes.deniedTools.length > 0
                ? { engellenenAraclar: firstRes.deniedTools }
                : {}),
            },
            status: 'pending_approval',
            approvalId,
            startedAt: new Date(startedAtMs).toISOString(),
          };
          toolCallsTrace.push(approvalTrace);
          emit({ type: 'tool_start', toolCall: approvalTrace });
          emit({ type: 'tool_approval_required', approvalId, toolCall: approvalTrace });

          const decision = await this.approvalManager.requestApproval(runId, approvalId);
          emit({
            type: 'tool_approval_resolved',
            approvalId,
            toolCallId: approvalTrace.id,
            decision: decision.approved ? 'approve' : 'reject',
            reason: decision.reason,
          });

          if (decision.switchToAuto) {
            await this.dataStore.updateSettings({ approvalMode: 'auto' });
          }

          if (!decision.approved) {
            const rejectMsg = decision.reason
              ? `Kullanıcı Copilot CLI izinlerini reddetti: ${decision.reason}`
              : 'Kullanıcı Copilot CLI araç/dizin/URL izinlerini onaylamadı.';
            approvalTrace.status = 'rejected';
            approvalTrace.error = rejectMsg;
            approvalTrace.durationMs = Date.now() - startedAtMs;
            emit({
              type: 'tool_result',
              toolCallId: approvalTrace.id,
              status: 'rejected',
              error: rejectMsg,
              durationMs: approvalTrace.durationMs,
            });
            const cancelReply = decision.reason
              ? `GitHub Copilot CLI izinleri onaylanmadığı için işlem durduruldu (${decision.reason}).`
              : 'GitHub Copilot CLI araç/dizin/URL izinleri onaylanmadığı için işlem çalıştırılmadı. İsterseniz üst çubuktan **Otomatik** moda geçip tekrar deneyebilirsiniz.';
            accumulatedText = cancelReply;
            emit({ type: 'text_delta', delta: cancelReply });
          } else {
            const approvedMsg = 'Copilot CLI izinleri onaylandı, istek yeniden çalıştırılıyor.';
            approvalTrace.status = 'completed';
            approvalTrace.result = approvedMsg;
            approvalTrace.durationMs = Date.now() - startedAtMs;
            emit({
              type: 'tool_result',
              toolCallId: approvalTrace.id,
              status: 'completed',
              result: approvedMsg,
              durationMs: approvalTrace.durationMs,
            });

            const retryRes = await runCopilotCliTurn({
              model: resolvedModel,
              systemPrompt,
              history: copilotHistory,
              mcpDefinitions: copilotMcps,
              allowAll: true,
              bufferText: false,
              signal: abortController.signal,
              emit: forwardCopilotEvent,
            });
            accumulatedText = retryRes.content;
            toolCallsTrace.push(...retryRes.toolCalls);
          }
        } else {
          accumulatedText = firstRes.content;
        }
      } else {
        const runtimeCfg = getAgentRuntimeConfig();
        const { messages: historyMessages, omittedCount } = buildBoundedHistoryMessages(
          conversation.messages,
          {
            maxMessages: runtimeCfg.historyMaxMessages,
            maxTotalChars: runtimeCfg.historyMaxChars,
          },
        );
        const finalSystemPrompt =
          omittedCount > 0
            ? `${systemPrompt}\n\n[Not: Bu sohbetteki en eski ${omittedCount} mesaj bağlam penceresi optimizasyonu nedeniyle dışarıda bırakıldı.]`
            : systemPrompt;

        const messages: OpenAIChatMessage[] = [
          { role: 'system', content: finalSystemPrompt },
          ...historyMessages,
        ];

        const tools = this.buildToolSchemas(serversInfo);
        const maxIterations = runtimeCfg.maxIterations;
        let reachedIterationLimit = false;

        for (let step = 0; step < maxIterations; step += 1) {
          if (abortController.signal.aborted) {
            throw new Error('İşlem kullanıcı tarafından durduruldu.');
          }

          const stepMessages =
            step >= 1 ? compactToolMessagesForIteration(messages) : messages;

          const result = await callLiteLLMChatStream({
            model: resolvedModel,
            messages: stepMessages,
            tools,
            signal: abortController.signal,
            onThinkingDelta: (delta) => {
              if (thinkingStartedAt === null) {
                thinkingStartedAt = Date.now();
              }
              accumulatedThinking += delta;
              emit({ type: 'thinking_delta', delta });
            },
            onTextDelta: (delta) => {
              if (thinkingStartedAt !== null) {
                thinkingDurationMs += Date.now() - thinkingStartedAt;
                thinkingStartedAt = null;
              }
              accumulatedText += delta;
              emit({ type: 'text_delta', delta });
            },
          });

          if (thinkingStartedAt !== null) {
            thinkingDurationMs += Date.now() - thinkingStartedAt;
            thinkingStartedAt = null;
          }

          if (result.toolCalls.length === 0) {
            break;
          }
          if (accumulatedText.trim().length > 0) {
            appendThinkingBlock(accumulatedText);
            accumulatedText = '';
            emit({ type: 'promote_to_thinking' });
          }
          if (step === maxIterations - 1) {
            reachedIterationLimit = true;
          }

          messages.push({
            role: 'assistant',
            content: result.content || null,
            tool_calls: result.toolCalls,
          });

          let shouldPauseForUser = false;

          for (let tcIdx = 0; tcIdx < result.toolCalls.length; ) {
            if (abortController.signal.aborted) {
              throw new Error('İşlem kullanıcı tarafından durduruldu.');
            }

            // Group contiguous read-only tool calls (2+) to run concurrently via Promise.all
            let batchEnd = tcIdx;
            while (
              batchEnd < result.toolCalls.length &&
              this.isParallelSafeReadTool(result.toolCalls[batchEnd].function.name)
            ) {
              batchEnd += 1;
            }

            if (batchEnd - tcIdx >= 2) {
              const batch = result.toolCalls.slice(tcIdx, batchEnd);
              const prepared = batch.map((tc) => {
                const fullName = tc.function.name;
                const args = safeParseJson(tc.function.arguments);
                const startedAtMs = Date.now();
                const startedAt = new Date(startedAtMs).toISOString();

                if (fullName === 'assistant__search_notes') {
                  const trace: ToolCallTrace = {
                    id: tc.id,
                    serverId: 'assistant',
                    serverLabel: 'Asistan Hafıza',
                    toolName: 'search_notes',
                    risk: 'read',
                    args,
                    status: 'running',
                    startedAt,
                  };
                  emit({ type: 'tool_start', toolCall: trace });
                  return { tc, fullName, args, startedAtMs, trace };
                }

                const regTool = this.mcpManager.getTool(fullName)!;
                const trace: ToolCallTrace = {
                  id: tc.id,
                  serverId: regTool.serverId,
                  serverLabel: regTool.serverLabel,
                  toolName: regTool.toolName,
                  risk: regTool.risk,
                  args,
                  status: 'running',
                  startedAt,
                };
                emit({ type: 'tool_start', toolCall: trace });
                return { tc, fullName, args, startedAtMs, trace };
              });

              const settled = await Promise.all(
                prepared.map(async (item) => {
                  const { tc, fullName, args, startedAtMs, trace } = item;
                  if (fullName === 'assistant__search_notes') {
                    const notes = this.dataStore.searchNotes({
                      category:
                        typeof args.category === 'string'
                          ? (args.category as NoteCategory)
                          : undefined,
                      query: typeof args.query === 'string' ? args.query : undefined,
                      tags: Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : undefined,
                    });
                    const resultText = JSON.stringify({ count: notes.length, notes });
                    trace.status = 'completed';
                    trace.result = resultText;
                    trace.durationMs = Date.now() - startedAtMs;
                    emit({
                      type: 'tool_result',
                      toolCallId: trace.id,
                      status: 'completed',
                      result: resultText,
                      durationMs: trace.durationMs,
                    });
                    return { trace, toolCallId: tc.id, content: resultText };
                  }

                  try {
                    const toolOut = await this.mcpManager.callTool(fullName, args, {
                      signal: abortController.signal,
                    });
                    const boundedText = truncateToolOutput(toolOut.text);
                    trace.durationMs = Date.now() - startedAtMs;
                    if (toolOut.isError) {
                      trace.status = 'error';
                      trace.error = boundedText;
                      emit({
                        type: 'tool_result',
                        toolCallId: trace.id,
                        status: 'error',
                        error: boundedText,
                        durationMs: trace.durationMs,
                      });
                    } else {
                      trace.status = 'completed';
                      trace.result = boundedText;
                      emit({
                        type: 'tool_result',
                        toolCallId: trace.id,
                        status: 'completed',
                        result: boundedText,
                        durationMs: trace.durationMs,
                      });
                    }
                    return { trace, toolCallId: tc.id, content: boundedText };
                  } catch (err) {
                    const errMsg = err instanceof Error ? err.message : String(err);
                    trace.status = 'error';
                    trace.error = errMsg;
                    trace.durationMs = Date.now() - startedAtMs;
                    emit({
                      type: 'tool_result',
                      toolCallId: trace.id,
                      status: 'error',
                      error: errMsg,
                      durationMs: trace.durationMs,
                    });
                    return {
                      trace,
                      toolCallId: tc.id,
                      content: `Araç çalıştırma hatası: ${errMsg}`,
                    };
                  }
                }),
              );

              for (const item of settled) {
                toolCallsTrace.push(item.trace);
                messages.push({
                  role: 'tool',
                  tool_call_id: item.toolCallId,
                  content: item.content,
                });
              }

              tcIdx = batchEnd;
              continue;
            }

            const tc = result.toolCalls[tcIdx];
            tcIdx += 1;

            const fullName = tc.function.name;
            const args = safeParseJson(tc.function.arguments);
            const startedAtMs = Date.now();
            const startedAt = new Date(startedAtMs).toISOString();

            if (fullName === 'assistant__ask_user') {
              const prompt: AskUserPrompt = {
                question: String(args.question ?? 'Devam etmek için ek bilgi gerekiyor.'),
                context: typeof args.context === 'string' ? args.context : undefined,
                options: Array.isArray(args.options)
                  ? args.options.map((o) => String(o))
                  : undefined,
              };
              askUserPrompt = prompt;
              const trace: ToolCallTrace = {
                id: tc.id,
                serverId: 'assistant',
                serverLabel: 'Asistan',
                toolName: 'ask_user',
                risk: 'read',
                args,
                status: 'completed',
                result: JSON.stringify(prompt),
                startedAt,
                durationMs: Date.now() - startedAtMs,
              };
              toolCallsTrace.push(trace);
              emit({ type: 'tool_start', toolCall: trace });
              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: 'completed',
                result: trace.result,
                durationMs: trace.durationMs ?? 0,
              });
              emit({ type: 'ask_user', prompt });
              shouldPauseForUser = true;
              break;
            }

            if (fullName === 'assistant__search_notes') {
              const trace: ToolCallTrace = {
                id: tc.id,
                serverId: 'assistant',
                serverLabel: 'Asistan Hafıza',
                toolName: 'search_notes',
                risk: 'read',
                args,
                status: 'running',
                startedAt,
              };
              toolCallsTrace.push(trace);
              emit({ type: 'tool_start', toolCall: trace });

              const notes = this.dataStore.searchNotes({
                category: typeof args.category === 'string' ? (args.category as NoteCategory) : undefined,
                query: typeof args.query === 'string' ? args.query : undefined,
                tags: Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : undefined,
              });
              const resultText = JSON.stringify({ count: notes.length, notes });
              trace.status = 'completed';
              trace.result = resultText;
              trace.durationMs = Date.now() - startedAtMs;

              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: 'completed',
                result: resultText,
                durationMs: trace.durationMs,
              });
              messages.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
              continue;
            }

            if (fullName === 'assistant__save_note') {
              const trace: ToolCallTrace = {
                id: tc.id,
                serverId: 'assistant',
                serverLabel: 'Asistan Hafıza',
                toolName: 'save_note',
                risk: 'write',
                args,
                status: 'running',
                startedAt,
              };
              toolCallsTrace.push(trace);
              emit({ type: 'tool_start', toolCall: trace });

              const saved = await this.dataStore.upsertNote({
                noteId: typeof args.note_id === 'string' ? args.note_id : undefined,
                title: String(args.title ?? 'Yeni Not'),
                category: (args.category as NoteCategory) || 'general',
                content: String(args.content ?? ''),
                tags: Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : undefined,
                mode: args.mode === 'append' ? 'append' : 'replace',
                pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
                source: 'assistant',
                enabled: true,
              });
              const resultText = JSON.stringify({
                ok: true,
                action: saved.action,
                note: saved.note,
              });
              trace.status = 'completed';
              trace.result = resultText;
              trace.durationMs = Date.now() - startedAtMs;

              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: 'completed',
                result: resultText,
                durationMs: trace.durationMs,
              });
              messages.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
              continue;
            }

            if (fullName === 'assistant__delete_note') {
              const noteId = String(args.note_id ?? '').trim();
              const trace: ToolCallTrace = {
                id: tc.id,
                serverId: 'assistant',
                serverLabel: 'Asistan Hafıza',
                toolName: 'delete_note',
                risk: 'write',
                args,
                status: 'running',
                startedAt,
              };
              toolCallsTrace.push(trace);

              const currentMode = this.dataStore.getSettings().approvalMode;
              if (currentMode === 'ask') {
                const approvalId = crypto.randomUUID();
                trace.status = 'pending_approval';
                trace.approvalId = approvalId;
                emit({ type: 'tool_start', toolCall: trace });
                emit({ type: 'tool_approval_required', approvalId, toolCall: trace });

                const decision = await this.approvalManager.requestApproval(runId, approvalId);
                emit({
                  type: 'tool_approval_resolved',
                  approvalId,
                  toolCallId: trace.id,
                  decision: decision.approved ? 'approve' : 'reject',
                  reason: decision.reason,
                });
                if (decision.switchToAuto) {
                  await this.dataStore.updateSettings({ approvalMode: 'auto' });
                }
                if (!decision.approved) {
                  const rejectMsg = decision.reason
                    ? `Kullanıcı not silme işlemini reddetti: ${decision.reason}`
                    : 'Kullanıcı not silme işlemini onaylamadı.';
                  trace.status = 'rejected';
                  trace.error = rejectMsg;
                  trace.durationMs = Date.now() - startedAtMs;
                  emit({
                    type: 'tool_result',
                    toolCallId: trace.id,
                    status: 'rejected',
                    error: rejectMsg,
                    durationMs: trace.durationMs,
                  });
                  messages.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ rejected: true, message: rejectMsg }),
                  });
                  continue;
                }
                trace.status = 'running';
              } else {
                emit({ type: 'tool_start', toolCall: trace });
              }

              const deleted = await this.dataStore.deleteNote(noteId);
              const resultText = JSON.stringify({ ok: deleted, noteId });
              trace.status = deleted ? 'completed' : 'error';
              if (deleted) trace.result = resultText;
              else trace.error = `Not bulunamadı: ${noteId}`;
              trace.durationMs = Date.now() - startedAtMs;

              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: deleted ? 'completed' : 'error',
                ...(deleted ? { result: resultText } : { error: trace.error }),
                durationMs: trace.durationMs,
              });
              messages.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
              continue;
            }

            const regTool = this.mcpManager.getTool(fullName);
            const splitIdx = fullName.indexOf('__');
            const serverId =
              regTool?.serverId ?? (splitIdx > 0 ? fullName.slice(0, splitIdx) : 'mcp');
            const serverLabel = regTool?.serverLabel ?? serverId;
            const toolName =
              regTool?.toolName ?? (splitIdx > 0 ? fullName.slice(splitIdx + 2) : fullName);
            const risk = regTool?.risk ?? 'write';

            const trace: ToolCallTrace = {
              id: tc.id,
              serverId,
              serverLabel,
              toolName,
              risk,
              args,
              status: 'running',
              startedAt,
            };
            toolCallsTrace.push(trace);

            if (!regTool && this.mcpManager.isToolDisabled(fullName)) {
              const disabledMsg = `Bu MCP aracı kullanıcı tarafından devre dışı bırakıldı: ${fullName}`;
              trace.status = 'error';
              trace.error = disabledMsg;
              trace.durationMs = Date.now() - startedAtMs;
              emit({ type: 'tool_start', toolCall: trace });
              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: 'error',
                error: disabledMsg,
                durationMs: trace.durationMs,
              });
              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                content: disabledMsg,
              });
              continue;
            }

            // Check latest settings in case user switched to auto mid-run
            const currentMode = this.dataStore.getSettings().approvalMode;
            if (risk === 'write' && currentMode === 'ask') {
              const approvalId = crypto.randomUUID();
              trace.status = 'pending_approval';
              trace.approvalId = approvalId;
              emit({ type: 'tool_start', toolCall: trace });
              emit({ type: 'tool_approval_required', approvalId, toolCall: trace });

              const decision = await this.approvalManager.requestApproval(runId, approvalId);
              emit({
                type: 'tool_approval_resolved',
                approvalId,
                toolCallId: trace.id,
                decision: decision.approved ? 'approve' : 'reject',
                reason: decision.reason,
              });

              if (decision.switchToAuto) {
                await this.dataStore.updateSettings({ approvalMode: 'auto' });
              }

              if (!decision.approved) {
                const rejectMsg = decision.reason
                  ? `Kullanıcı bu işlemi reddetti: ${decision.reason}`
                  : 'Kullanıcı bu yazma işlemini onaylamadı.';
                trace.status = 'rejected';
                trace.error = rejectMsg;
                trace.durationMs = Date.now() - startedAtMs;
                emit({
                  type: 'tool_result',
                  toolCallId: trace.id,
                  status: 'rejected',
                  error: rejectMsg,
                  durationMs: trace.durationMs,
                });
                messages.push({
                  role: 'tool',
                  tool_call_id: tc.id,
                  content: JSON.stringify({ rejected: true, message: rejectMsg }),
                });
                continue;
              }
              trace.status = 'running';
            } else {
              emit({ type: 'tool_start', toolCall: trace });
            }

            try {
              const toolOut = await this.mcpManager.callTool(fullName, args, {
                signal: abortController.signal,
              });
              const boundedText = truncateToolOutput(toolOut.text);
              trace.durationMs = Date.now() - startedAtMs;

              if (toolOut.isError) {
                trace.status = 'error';
                trace.error = boundedText;
                emit({
                  type: 'tool_result',
                  toolCallId: trace.id,
                  status: 'error',
                  error: boundedText,
                  durationMs: trace.durationMs,
                });
              } else {
                trace.status = 'completed';
                trace.result = boundedText;
                emit({
                  type: 'tool_result',
                  toolCallId: trace.id,
                  status: 'completed',
                  result: boundedText,
                  durationMs: trace.durationMs,
                });
              }

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                content: boundedText,
              });
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              trace.status = 'error';
              trace.error = errMsg;
              trace.durationMs = Date.now() - startedAtMs;
              emit({
                type: 'tool_result',
                toolCallId: trace.id,
                status: 'error',
                error: errMsg,
                durationMs: trace.durationMs,
              });
              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                content: `Araç çalıştırma hatası: ${errMsg}`,
              });
            }
          }

          if (shouldPauseForUser) {
            reachedIterationLimit = false;
            break;
          }
        }

        if (reachedIterationLimit && !askUserPrompt) {
          askUserPrompt = {
            question: `Maksimum araç adım sınırına (${maxIterations}) ulaşıldı. Kaldığım yerden devam etmemi ister misiniz?`,
            context:
              'Karmaşık görevlerde daha yüksek adım limiti için .env dosyasında AGENT_MAX_ITERATIONS değerini artırabilirsiniz.',
            options: ['Devam et'],
          };
          emit({ type: 'ask_user', prompt: askUserPrompt });
        }
      }

      const persistedToolCalls =
        toolCallsTrace.length > 0
          ? toolCallsTrace.map((tc) => ({
              ...tc,
              result: truncatePersistedToolResult(tc.result),
            }))
          : undefined;

      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: accumulatedText,
        thinking: accumulatedThinking.trim() || undefined,
        thinkingDurationMs: thinkingDurationMs > 0 ? thinkingDurationMs : undefined,
        createdAt: new Date().toISOString(),
        toolCalls: persistedToolCalls,
        askUser: askUserPrompt,
      };

      const updatedConv = await this.dataStore.appendMessage(
        params.conversationId,
        assistantMsg,
      );

      emit({
        type: 'done',
        message: assistantMsg,
        conversationTitle: updatedConv.title,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(`[orchestrator] Sohbet hatası (runId=${runId}):`, errorMessage);
      if (accumulatedText || accumulatedThinking.trim() || toolCallsTrace.length > 0) {
        const partialMsg: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: accumulatedText
            ? `${accumulatedText}\n\n> ⚠️ ${errorMessage}`
            : `⚠️ ${errorMessage}`,
          thinking: accumulatedThinking.trim() || undefined,
          thinkingDurationMs: thinkingDurationMs > 0 ? thinkingDurationMs : undefined,
          createdAt: new Date().toISOString(),
          toolCalls: toolCallsTrace.length > 0 ? toolCallsTrace : undefined,
        };
        await this.dataStore.appendMessage(params.conversationId, partialMsg).catch(() => {});
      }
      emit({ type: 'error', error: errorMessage });
    } finally {
      this.approvalManager.cancelRunApprovals(runId);
      this.activeRuns.delete(runId);
    }
  }
}
