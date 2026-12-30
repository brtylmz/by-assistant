import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChatStreamEvent, ToolCallTrace } from '@by-assistant/shared';
import { getAgentRuntimeConfig, getCopilotConfig, WORKSPACE_ROOT } from '../env.js';
import type { McpServerDefinition } from '../mcp/registry.js';
import { CREDENTIAL_SERVER_OWNER } from '../security/credentialManager.js';

export type ParsedCopilotEvent =
  | { kind: 'text_delta'; delta: string }
  | { kind: 'final_message'; content: string }
  | {
      kind: 'tool_start';
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      kind: 'tool_result';
      toolCallId: string;
      success: boolean;
      result?: string;
      error?: string;
    }
  | { kind: 'error'; error: string }
  | { kind: 'ignore' };

interface CopilotJsonEnvelope {
  type?: string;
  data?: Record<string, unknown>;
  error?: { message?: string } | string;
}

function parseMaybeObject(val: unknown): Record<string, unknown> {
  if (!val) return {};
  if (typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw: val };
    }
    return { raw: val };
  }
  return { value: val };
}

function formatResultString(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

/**
 * Parses a single JSONL (or plain text fallback) line emitted by
 * `copilot --output-format json --silent` (prompt delivered over stdin).
 */
export function parseCopilotJsonLine(rawLine: string): ParsedCopilotEvent {
  const line = rawLine.trim();
  if (!line) return { kind: 'ignore' };

  if (!line.startsWith('{')) {
    return { kind: 'text_delta', delta: `${rawLine}\n` };
  }

  let env: CopilotJsonEnvelope;
  try {
    env = JSON.parse(line) as CopilotJsonEnvelope;
  } catch {
    return { kind: 'text_delta', delta: `${rawLine}\n` };
  }

  const type = String(env.type ?? '');
  const data = env.data ?? {};

  if (type === 'assistant.message_delta') {
    const delta =
      typeof data.deltaContent === 'string'
        ? data.deltaContent
        : typeof data.delta === 'string'
          ? data.delta
          : '';
    return delta ? { kind: 'text_delta', delta } : { kind: 'ignore' };
  }

  if (type === 'assistant.message') {
    const content = typeof data.content === 'string' ? data.content : '';
    return content ? { kind: 'final_message', content } : { kind: 'ignore' };
  }

  if (type === 'tool.execution_start') {
    const toolCallId = String(
      data.toolCallId ?? data.tool_call_id ?? data.id ?? crypto.randomUUID(),
    );
    const toolName = String(
      data.toolName ?? data.tool_name ?? data.name ?? 'copilot_tool',
    );
    const args = parseMaybeObject(data.arguments ?? data.input ?? data.args);
    return { kind: 'tool_start', toolCallId, toolName, args };
  }

  if (type === 'tool.execution_complete') {
    const toolCallId = String(data.toolCallId ?? data.tool_call_id ?? data.id ?? '');
    const success = data.success !== false && !data.error;
    const result = formatResultString(data.result ?? data.output);
    const error = data.error
      ? typeof data.error === 'string'
        ? data.error
        : formatResultString(data.error)
      : undefined;
    return { kind: 'tool_result', toolCallId, success, result, error };
  }

  if (type === 'error' || type === 'session.error') {
    const msg =
      typeof data.message === 'string'
        ? data.message
        : typeof env.error === 'string'
          ? env.error
          : typeof env.error?.message === 'string'
            ? env.error.message
            : 'GitHub Copilot CLI hatası';
    return { kind: 'error', error: msg };
  }

  return { kind: 'ignore' };
}

export type CopilotMcpServerDefinition = McpServerDefinition & {
  enabledTools?: string[];
};

/**
 * Builds the official Copilot CLI `--additional-mcp-config` JSON structure
 * containing only enabled and Copilot-allowed MCP servers (and optional tool allowlists).
 */
export function buildCopilotMcpConfigJson(
  definitions: CopilotMcpServerDefinition[],
): {
  mcpServers: Record<
    string,
    {
      type: 'local';
      command: string;
      args: string[];
      env?: Record<string, string>;
      tools?: string[];
    }
  >;
} {
  const mcpServers: Record<
    string,
    {
      type: 'local';
      command: string;
      args: string[];
      env?: Record<string, string>;
      tools?: string[];
    }
  > = {};

  for (const def of definitions) {
    if (Array.isArray(def.enabledTools) && def.enabledTools.length === 0) {
      continue;
    }

    mcpServers[def.id] = {
      type: 'local',
      command: def.command,
      args: def.args,
      ...(def.env && Object.keys(def.env).length > 0 ? { env: def.env } : {}),
      ...(Array.isArray(def.enabledTools) ? { tools: def.enabledTools } : {}),
    };
  }

  return { mcpServers };
}

function splitMcpToolName(rawName: string): { serverId: string; toolName: string } {
  if (rawName.includes('__')) {
    const idx = rawName.indexOf('__');
    return {
      serverId: rawName.slice(0, idx) || 'copilot',
      toolName: rawName.slice(idx + 2) || rawName,
    };
  }
  if (rawName.includes('-')) {
    const idx = rawName.indexOf('-');
    const maybeServer = rawName.slice(0, idx);
    if (['filesystem', 'terminal', 'browser', 'desktop', 'jira', 'confluence', 'gitlab', 'concourse', 'opensearch', 'influxdb', 'outlook'].includes(maybeServer)) {
      return { serverId: maybeServer, toolName: rawName.slice(idx + 1) };
    }
  }
  return { serverId: 'copilot', toolName: rawName };
}

export interface CopilotCliDeniedTool {
  serverId: string;
  toolName: string;
  args: Record<string, unknown>;
  error?: string;
}

export interface CopilotCliTurnResult {
  content: string;
  toolCalls: ToolCallTrace[];
  permissionDenied: boolean;
  permissionDeniedReason?: string;
  deniedTools: CopilotCliDeniedTool[];
}

const COPILOT_PERMISSION_DENIED_RE =
  /permission denied|no interactive user response|could not request permission|interactive session so the user can approve|requires user approval|approval required/i;

/**
 * Checks whether Copilot CLI output/error text indicates a non-interactive permission denial.
 */
export function isCopilotPermissionDenied(text?: string | null): boolean {
  if (!text) return false;
  return COPILOT_PERMISSION_DENIED_RE.test(text);
}

/**
 * Builds official GitHub Copilot CLI non-interactive arguments.
 * Prompts are delivered via `stdin` (with `-p` / `--prompt` omitted completely,
 * since Copilot CLI treats `-p -` as literal prompt text and ignores stdin when
 * `-p` is present) to avoid Windows `ENAMETOOLONG` and POSIX `ARG_MAX` limits.
 * When `allowAll` is true, passes `--allow-all-tools`, `--allow-all-paths`,
 * and `--allow-all-urls` so tools, paths outside workspace, and URLs are approved cleanly.
 */
export function buildCopilotCliArgs(params: {
  model: string;
  allowAll: boolean;
  tempConfigPath?: string;
}): string[] {
  const args: string[] = [
    '--model',
    params.model,
    '--output-format',
    'json',
    '--silent',
    '--disable-builtin-mcps',
  ];

  if (params.allowAll) {
    args.push('--allow-all-tools', '--allow-all-paths', '--allow-all-urls');
  }

  if (params.tempConfigPath) {
    args.push('--additional-mcp-config', `@${params.tempConfigPath}`);
  }

  return args;
}

function quoteCmdArg(arg: string): string {
  if (arg.length > 0 && /^[A-Za-z0-9_./:@=\\-]+$/.test(arg)) {
    return arg;
  }
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

export function buildCopilotSpawnSpec(
  cliPath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec || 'cmd.exe',
): {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
} {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath)) {
    const cmdLine = [cliPath, ...args].map(quoteCmdArg).join(' ');
    return {
      command: comSpec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      windowsVerbatimArguments: true,
    };
  }
  return {
    command: cliPath,
    args,
  };
}

function summarizeReason(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= 400) return clean;
  return `${clean.slice(0, 397)}...`;
}

export async function runCopilotCliTurn(params: {
  model: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  mcpDefinitions: CopilotMcpServerDefinition[];
  allowAll: boolean;
  bufferText?: boolean;
  signal?: AbortSignal;
  emit: (event: ChatStreamEvent) => void;
}): Promise<CopilotCliTurnResult> {
  const cfg = getCopilotConfig();
  if (!cfg.enabled) {
    throw new Error('GitHub Copilot CLI .env içinde COPILOT_ENABLED=false ile kapatılmış.');
  }
  const cliPath = cfg.cliPath;
  if (!cliPath) {
    throw new Error(
      'GitHub Copilot CLI (`copilot`) sistemde bulunamadı. Kurup `copilot login` yaptıktan sonra yeniden deneyin veya .env içinde COPILOT_CLI_PATH tanımlayın.',
    );
  }

  const bufferText = params.bufferText ?? !params.allowAll;
  const slice = params.history.slice(-8);
  const maxOlderMsgChars = 3_500;
  const maxTotalTranscriptChars = 24_000;
  const formattedLines: string[] = [];
  let transcriptChars = 0;

  for (let i = slice.length - 1; i >= 0; i -= 1) {
    const m = slice[i];
    const isNewest = i === slice.length - 1;
    let body = m.content;
    if (!isNewest && body.length > maxOlderMsgChars) {
      body = `${body.slice(0, 2_400)}\n... [eski mesaj kısaltıldı: ${body.length} karakter] ...\n${body.slice(-800)}`;
    }
    const line = `${m.role === 'user' ? 'Kullanıcı' : 'Asistan'}: ${body}`;
    if (!isNewest && transcriptChars + line.length > maxTotalTranscriptChars) {
      continue;
    }
    formattedLines.push(line);
    transcriptChars += line.length;
  }
  const recentTranscript = formattedLines.reverse().join('\n\n');

  const combinedPrompt = `<SYSTEM_INSTRUCTIONS>
${params.systemPrompt}

Önemli Not (Copilot CLI Modu):
- Şu an GitHub Copilot CLI sağlayıcısı üzerinden çalışıyorsun.
- Yalnızca sana sunulan MCP araçlarını ve lokal araçları kullan; erişimin kapalı olan şirket içi MCP sunucularına ulaşmaya çalışma.
</SYSTEM_INSTRUCTIONS>

<CONVERSATION>
${recentTranscript}
</CONVERSATION>

Son kullanıcı mesajına doğrudan yanıt ver.`;

  const tempDir = path.join(os.tmpdir(), 'by-assistant-copilot');
  await fs.mkdir(tempDir, { recursive: true });
  const tempConfigPath = path.join(tempDir, `mcp-${crypto.randomUUID()}.json`);
  const mcpConfig = buildCopilotMcpConfigJson(params.mcpDefinitions);
  const includedMcpIds = Object.keys(mcpConfig.mcpServers);
  const hasMcps = includedMcpIds.length > 0;
  if (hasMcps) {
    await fs.writeFile(
      tempConfigPath,
      JSON.stringify(mcpConfig, null, 2),
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  const args = buildCopilotCliArgs({
    model: params.model,
    allowAll: params.allowAll,
    tempConfigPath: hasMcps ? tempConfigPath : undefined,
  });

  const timeoutMs = getAgentRuntimeConfig().litellmTimeoutMs;
  const startedAt = Date.now();
  console.log(
    `[copilot-cli] ${cliPath} --model ${params.model} | allowAll=${params.allowAll} | promptChars=${combinedPrompt.length} | allowedMcps=[${includedMcpIds.join(',')}]`,
  );

  const toolCalls: ToolCallTrace[] = [];
  const toolStartTimes = new Map<string, number>();
  let streamedContent = '';
  let finalMessageContent = '';
  let lastError: string | null = null;
  let capturedStderr = '';

  try {
    await new Promise<void>((resolve, reject) => {
      if (params.signal?.aborted) {
        reject(new Error('İşlem kullanıcı tarafından durduruldu.'));
        return;
      }

      const spawnSpec = buildCopilotSpawnSpec(cliPath, args);
      const childEnv: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (CREDENTIAL_SERVER_OWNER.has(k)) continue;
        childEnv[k] = v;
      }
      const child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd: WORKSPACE_ROOT,
        env: childEnv,
        shell: false,
        windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdoutBuffer = '';
      let stderrText = '';
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        capturedStderr = stderrText;
        if (err) reject(err);
        else resolve();
      };

      child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
        if (
          err.code === 'EPIPE' ||
          err.code === 'EOF' ||
          err.code === 'ERR_STREAM_DESTROYED'
        ) {
          return;
        }
        finish(new Error(`Copilot CLI stdin yazma hatası: ${err.message}`));
      });

      child.once('spawn', () => {
        if (settled) return;
        child.stdin?.end(combinedPrompt, 'utf8');
      });

      const onAbort = () => {
        child.stdin?.destroy();
        child.kill('SIGTERM');
        setTimeout(() => {
          if (!child.killed) child.kill('SIGKILL');
        }, 1500).unref();
        finish(new Error('İşlem kullanıcı tarafından durduruldu.'));
      };

      params.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        child.stdin?.destroy();
        child.kill('SIGTERM');
        finish(new Error(`Copilot CLI yanıtı ${Math.round(timeoutMs / 1000)}s zaman aşımına uğradı.`));
      }, timeoutMs);

      const handleLine = (line: string) => {
        const parsed = parseCopilotJsonLine(line);
        switch (parsed.kind) {
          case 'text_delta':
            streamedContent += parsed.delta;
            if (!bufferText) {
              params.emit({ type: 'text_delta', delta: parsed.delta });
            }
            break;
          case 'final_message':
            finalMessageContent = parsed.content;
            break;
          case 'tool_start': {
            const { serverId, toolName } = splitMcpToolName(parsed.toolName);
            const nowMs = Date.now();
            toolStartTimes.set(parsed.toolCallId, nowMs);
            const trace: ToolCallTrace = {
              id: parsed.toolCallId,
              serverId,
              serverLabel: serverId === 'copilot' ? 'Copilot CLI' : serverId,
              toolName,
              risk: 'read',
              args: parsed.args,
              status: 'running',
              startedAt: new Date(nowMs).toISOString(),
            };
            toolCalls.push(trace);
            params.emit({ type: 'tool_start', toolCall: trace });
            break;
          }
          case 'tool_result': {
            const startMs = toolStartTimes.get(parsed.toolCallId) ?? Date.now();
            const durationMs = Date.now() - startMs;
            const status = parsed.success ? 'completed' : 'error';
            const trace = toolCalls.find((t) => t.id === parsed.toolCallId);
            if (trace) {
              trace.status = status;
              trace.result = parsed.result;
              trace.error = parsed.error;
              trace.durationMs = durationMs;
            }
            params.emit({
              type: 'tool_result',
              toolCallId: parsed.toolCallId,
              status,
              result: parsed.result,
              error: parsed.error,
              durationMs,
            });
            break;
          }
          case 'error':
            lastError = parsed.error;
            break;
          case 'ignore':
            break;
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        let idx = stdoutBuffer.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuffer.slice(0, idx);
          stdoutBuffer = stdoutBuffer.slice(idx + 1);
          handleLine(line);
          idx = stdoutBuffer.indexOf('\n');
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrText.length < 16_000) {
          stderrText += chunk.toString('utf8');
        }
      });

      child.on('error', (err) => {
        finish(new Error(`Copilot CLI başlatılamadı: ${err.message}`));
      });

      child.on('close', (code) => {
        if (stdoutBuffer.trim()) {
          for (const rem of stdoutBuffer.split(/\r?\n/)) {
            handleLine(rem);
          }
        }

        const assistantText = streamedContent || finalMessageContent;
        const detectedPermissionDenial =
          !params.allowAll &&
          (isCopilotPermissionDenied(lastError) ||
            isCopilotPermissionDenied(stderrText) ||
            isCopilotPermissionDenied(assistantText) ||
            toolCalls.some(
              (t) =>
                isCopilotPermissionDenied(t.error) || isCopilotPermissionDenied(t.result),
            ));

        if (detectedPermissionDenial) {
          finish();
          return;
        }

        if (code !== 0) {
          const detail = lastError || stderrText.trim() || `Copilot CLI çıkış kodu: ${code}`;
          finish(new Error(`Copilot CLI hatası: ${detail}`));
          return;
        }
        if (lastError && !streamedContent && !finalMessageContent) {
          finish(new Error(`Copilot CLI hatası: ${lastError}`));
          return;
        }
        finish();
      });
    });
  } finally {
    if (hasMcps) {
      await fs.rm(tempConfigPath, { force: true }).catch(() => {});
    }
  }

  const deniedTools: CopilotCliDeniedTool[] = toolCalls
    .filter((t) => isCopilotPermissionDenied(t.error) || isCopilotPermissionDenied(t.result))
    .map((t) => ({
      serverId: t.serverId,
      toolName: t.toolName,
      args: t.args,
      error: t.error ?? t.result,
    }));

  const combinedText = streamedContent || finalMessageContent;
  const permissionDenied =
    !params.allowAll &&
    (isCopilotPermissionDenied(lastError) ||
      isCopilotPermissionDenied(capturedStderr) ||
      isCopilotPermissionDenied(combinedText) ||
      deniedTools.length > 0);

  if (permissionDenied) {
    const rawReason =
      (isCopilotPermissionDenied(lastError) ? lastError : null) ||
      deniedTools[0]?.error ||
      (isCopilotPermissionDenied(capturedStderr) ? capturedStderr : null) ||
      (isCopilotPermissionDenied(combinedText) ? combinedText : null) ||
      'Copilot CLI araç, dizin veya URL erişimi için onay istiyor.';

    console.log(
      `[copilot-cli] İzin reddi yakalandı (${Date.now() - startedAt}ms) | deniedTools=${deniedTools.length}`,
    );

    return {
      content: '',
      toolCalls,
      permissionDenied: true,
      permissionDeniedReason: summarizeReason(rawReason),
      deniedTools,
    };
  }

  let content = streamedContent;
  if (!content && finalMessageContent) {
    content = finalMessageContent;
    params.emit({ type: 'text_delta', delta: finalMessageContent });
  } else if (bufferText && content) {
    params.emit({ type: 'text_delta', delta: content });
  }

  console.log(
    `[copilot-cli] Tamamlandı (${Date.now() - startedAt}ms) | chars=${content.length} | toolCalls=${toolCalls.length}`,
  );

  return {
    content,
    toolCalls,
    permissionDenied: false,
    deniedTools: [],
  };
}
