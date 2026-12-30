import { onPremFetch, readJsonOrThrow } from '@by-assistant/shared';
import { getAgentRuntimeConfig, getLiteLLMConfig } from '../env.js';

export interface OpenAIToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AccumulatedToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type OpenAIChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: AccumulatedToolCall[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface LiteLLMStreamResult {
  content: string;
  thinking: string;
  toolCalls: AccumulatedToolCall[];
  finishReason: string | null;
}

interface StreamChunkPayload {
  error?: { message?: string };
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
}

const OPEN_THINK_TAGS = ['<think>', '<thinking>'];
const CLOSE_THINK_TAGS = ['</think>', '</thinking>'];

function createThinkTagSplitter(
  onContent: (delta: string) => void,
  onThinking: (delta: string) => void,
) {
  let pending = '';
  let insideThink = false;
  let activeCloseTag = '</think>';
  let trimLeadingContentWhitespace = false;

  const emitContent = (text: string) => {
    if (!text) return;
    let out = text;
    if (trimLeadingContentWhitespace) {
      out = out.replace(/^\s+/, '');
      if (!out) return;
      trimLeadingContentWhitespace = false;
    }
    onContent(out);
  };

  const matchTagPrefixLength = (lower: string, tags: string[]): number => {
    for (const tag of tags) {
      if (tag.startsWith(lower) && lower.length < tag.length) {
        return lower.length;
      }
    }
    return 0;
  };

  const drain = (flushAll: boolean) => {
    while (pending.length > 0) {
      const lower = pending.toLowerCase();
      if (insideThink) {
        const closeIdx = lower.indexOf(activeCloseTag);
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            onThinking(pending.slice(0, closeIdx));
          }
          pending = pending.slice(closeIdx + activeCloseTag.length);
          insideThink = false;
          trimLeadingContentWhitespace = true;
          continue;
        }
        const lastLt = pending.lastIndexOf('<');
        if (!flushAll && lastLt !== -1) {
          const tail = lower.slice(lastLt);
          if (tail.length < activeCloseTag.length && activeCloseTag.startsWith(tail)) {
            if (lastLt > 0) {
              onThinking(pending.slice(0, lastLt));
              pending = pending.slice(lastLt);
            }
            break;
          }
        }
        onThinking(pending);
        pending = '';
      } else {
        let bestIdx = -1;
        let matchedTag = '';
        for (let i = 0; i < OPEN_THINK_TAGS.length; i += 1) {
          const tag = OPEN_THINK_TAGS[i];
          const idx = lower.indexOf(tag);
          if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
            bestIdx = idx;
            matchedTag = tag;
            activeCloseTag = CLOSE_THINK_TAGS[i];
          }
        }
        if (bestIdx !== -1) {
          if (bestIdx > 0) {
            emitContent(pending.slice(0, bestIdx));
          }
          pending = pending.slice(bestIdx + matchedTag.length);
          insideThink = true;
          continue;
        }
        const lastLt = pending.lastIndexOf('<');
        if (!flushAll && lastLt !== -1) {
          const tail = lower.slice(lastLt);
          if (tail.length <= 10 && matchTagPrefixLength(tail, OPEN_THINK_TAGS) > 0) {
            if (lastLt > 0) {
              emitContent(pending.slice(0, lastLt));
              pending = pending.slice(lastLt);
            }
            break;
          }
        }
        emitContent(pending);
        pending = '';
      }
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      pending += chunk;
      drain(false);
    },
    flush() {
      drain(true);
    },
  };
}

function parseNonStreamingCompletion(
  payload: StreamChunkPayload,
  onTextDelta?: (delta: string) => void,
  onThinkingDelta?: (delta: string) => void,
): LiteLLMStreamResult {
  if (payload.error?.message) {
    throw new Error(`LiteLLM hatası: ${payload.error.message}`);
  }
  const choice = payload.choices?.[0];
  const msg = choice?.message;
  const rawReasoning = msg?.reasoning_content ?? msg?.reasoning ?? '';
  let content = '';
  let thinking = rawReasoning;

  if (rawReasoning) {
    onThinkingDelta?.(rawReasoning);
  }

  const splitter = createThinkTagSplitter(
    (delta) => {
      content += delta;
      onTextDelta?.(delta);
    },
    (delta) => {
      thinking += delta;
      onThinkingDelta?.(delta);
    },
  );
  splitter.push(msg?.content ?? '');
  splitter.flush();

  const toolCalls: AccumulatedToolCall[] = (msg?.tool_calls ?? []).map((tc, idx) => ({
    id: tc.id || `call_${idx}`,
    type: 'function',
    function: {
      name: tc.function?.name ?? '',
      arguments:
        typeof tc.function?.arguments === 'string'
          ? tc.function.arguments
          : JSON.stringify(tc.function?.arguments ?? {}),
    },
  }));

  if (!content && thinking && toolCalls.length === 0) {
    content = thinking;
    thinking = '';
    onTextDelta?.(content);
  }

  return {
    content,
    thinking,
    toolCalls,
    finishReason: choice?.finish_reason ?? null,
  };
}

/**
 * Parses an OpenAI-compatible SSE stream (from LiteLLM), invoking onTextDelta
 * and onThinkingDelta incrementally and accumulating fragmented delta.tool_calls by index.
 * Also handles proxies that ignore stream=true and return a single JSON object.
 */
export async function parseLiteLLMStream(
  body: ReadableStream<Uint8Array>,
  onTextDelta?: (delta: string) => void,
  onThinkingDelta?: (delta: string) => void,
): Promise<LiteLLMStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawCaptured = '';
  let sawSseDataLine = false;
  let content = '';
  let thinking = '';
  let finishReason: string | null = null;
  const toolCallsByIndex = new Map<number, AccumulatedToolCall>();

  const splitter = createThinkTagSplitter(
    (delta) => {
      content += delta;
      onTextDelta?.(delta);
    },
    (delta) => {
      thinking += delta;
      onThinkingDelta?.(delta);
    },
  );

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith('data:')) return;
    sawSseDataLine = true;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') return;

    let payload: StreamChunkPayload;
    try {
      payload = JSON.parse(payloadStr) as StreamChunkPayload;
    } catch {
      return;
    }

    if (payload.error?.message) {
      throw new Error(`LiteLLM akış hatası: ${payload.error.message}`);
    }

    const choice = payload.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }

    const delta = choice.delta;
    if (!delta) return;

    const reasoningChunk = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoningChunk === 'string' && reasoningChunk.length > 0) {
      thinking += reasoningChunk;
      onThinkingDelta?.(reasoningChunk);
    }

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      splitter.push(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = typeof tc.index === 'number' ? tc.index : 0;
        let current = toolCallsByIndex.get(index);
        if (!current) {
          current = {
            id: tc.id || `call_${index}`,
            type: 'function',
            function: { name: '', arguments: '' },
          };
          toolCallsByIndex.set(index, current);
        }
        if (tc.id) {
          current.id = tc.id;
        }
        if (tc.function?.name) {
          current.function.name += tc.function.name;
        }
        if (tc.function?.arguments) {
          current.function.arguments += tc.function.arguments;
        }
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    buffer += chunk;
    if (!sawSseDataLine && rawCaptured.length < 200_000) {
      rawCaptured += chunk;
    }

    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      processLine(line);
      newlineIdx = buffer.indexOf('\n');
    }
  }

  const tail = decoder.decode();
  buffer += tail;
  if (!sawSseDataLine && rawCaptured.length < 200_000) {
    rawCaptured += tail;
  }
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      processLine(line);
    }
  }

  // Fallback if upstream ignored stream=true and returned a plain JSON response
  if (!sawSseDataLine && rawCaptured.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawCaptured.trim()) as StreamChunkPayload;
      return parseNonStreamingCompletion(parsed, onTextDelta, onThinkingDelta);
    } catch {
      // fall through
    }
  }

  splitter.flush();

  const toolCalls = Array.from(toolCallsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);

  if (!content && thinking && toolCalls.length === 0) {
    content = thinking;
    thinking = '';
    onTextDelta?.(content);
  }

  return { content, thinking, toolCalls, finishReason };
}

export async function callLiteLLMChatStream(params: {
  model: string;
  messages: OpenAIChatMessage[];
  tools: OpenAIToolSchema[];
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
}): Promise<LiteLLMStreamResult> {
  const cfg = getLiteLLMConfig();
  if (!cfg.isConfigured) {
    throw new Error(
      'LiteLLM yapılandırılmamış. Lütfen .env dosyasında LITELLM_BASE_URL ve LITELLM_API_KEY alanlarını doldurun.',
    );
  }

  const model = params.model || cfg.defaultModel;
  const endpoint = `${cfg.apiBase}/chat/completions`;
  const body: Record<string, unknown> = {
    model,
    messages: params.messages,
    stream: true,
    temperature: 0.2,
  };
  if (params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = 'auto';
  }

  const startedAt = Date.now();
  console.log(
    `[litellm] POST ${endpoint} | model=${model} | messages=${params.messages.length} | tools=${params.tools.length}`,
  );

  const runtimeCfg = getAgentRuntimeConfig();
  const res = await onPremFetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    },
    body: JSON.stringify(body),
    timeoutMs: runtimeCfg.litellmTimeoutMs,
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`[litellm] HTTP ${res.status} (${Date.now() - startedAt}ms): ${errText.slice(0, 500)}`);
    throw new Error(
      `LiteLLM HTTP ${res.status} ${res.statusText} (${endpoint}, model=${model}): ${errText.slice(0, 500)}`,
    );
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as StreamChunkPayload;
    const parsed = parseNonStreamingCompletion(
      json,
      params.onTextDelta,
      params.onThinkingDelta,
    );
    console.log(
      `[litellm] JSON yanıt tamamlandı (${Date.now() - startedAt}ms) | chars=${parsed.content.length} | toolCalls=${parsed.toolCalls.length}`,
    );
    return parsed;
  }

  if (!res.body) {
    throw new Error('LiteLLM yanıt gövdesi boş döndü.');
  }

  const streamed = await parseLiteLLMStream(
    res.body as unknown as ReadableStream<Uint8Array>,
    params.onTextDelta,
    params.onThinkingDelta,
  );
  console.log(
    `[litellm] SSE yanıt tamamlandı (${Date.now() - startedAt}ms) | chars=${streamed.content.length} | toolCalls=${streamed.toolCalls.length}`,
  );
  return streamed;
}

type LiteLLMModelsResult = {
  models: string[];
  source: 'litellm' | 'fallback';
  configured: boolean;
  defaultModel: string;
};

const LITELLM_MODELS_TTL_MS = 60_000;
const LITELLM_MODELS_FALLBACK_TTL_MS = 10_000;
let modelsCache: { key: string; value: LiteLLMModelsResult; expiresAt: number } | null = null;
let inflightModelsFetch: { key: string; promise: Promise<LiteLLMModelsResult> } | null = null;

export function clearLiteLLMModelsCache(): void {
  modelsCache = null;
  inflightModelsFetch = null;
}

export async function fetchLiteLLMModels(): Promise<LiteLLMModelsResult> {
  const cfg = getLiteLLMConfig();
  if (!cfg.isConfigured) {
    return {
      models: cfg.configuredModels,
      source: 'fallback',
      configured: false,
      defaultModel: cfg.defaultModel,
    };
  }

  const cacheKey = `${cfg.apiBase}\0${cfg.apiKey}\0${cfg.defaultModel}\0${cfg.configuredModels.join(',')}`;
  if (modelsCache && modelsCache.key === cacheKey && Date.now() < modelsCache.expiresAt) {
    return modelsCache.value;
  }
  if (inflightModelsFetch && inflightModelsFetch.key === cacheKey) {
    return inflightModelsFetch.promise;
  }

  const promise = (async (): Promise<LiteLLMModelsResult> => {
    try {
      const res = await onPremFetch(`${cfg.apiBase}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          Accept: 'application/json',
        },
        timeoutMs: 10_000,
      });
      const data = await readJsonOrThrow<{ data?: Array<{ id: string }> }>(
        res,
        'LiteLLM Modeller',
      );
      const ids = (data.data ?? []).map((m) => m.id).filter(Boolean);
      const merged = Array.from(new Set([cfg.defaultModel, ...ids, ...cfg.configuredModels]));
      const result: LiteLLMModelsResult = {
        models: merged,
        source: 'litellm',
        configured: true,
        defaultModel: cfg.defaultModel,
      };
      modelsCache = { key: cacheKey, value: result, expiresAt: Date.now() + LITELLM_MODELS_TTL_MS };
      return result;
    } catch {
      const result: LiteLLMModelsResult = {
        models: cfg.configuredModels,
        source: 'fallback',
        configured: true,
        defaultModel: cfg.defaultModel,
      };
      modelsCache = {
        key: cacheKey,
        value: result,
        expiresAt: Date.now() + LITELLM_MODELS_FALLBACK_TTL_MS,
      };
      return result;
    }
  })();

  inflightModelsFetch = { key: cacheKey, promise };
  void promise.finally(() => {
    if (inflightModelsFetch?.promise === promise) {
      inflightModelsFetch = null;
    }
  });
  return promise;
}
