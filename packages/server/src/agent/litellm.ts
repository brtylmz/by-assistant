import { onPremFetch, readJsonOrThrow } from '@by-assistant/shared';
import { getLiteLLMConfig } from '../env.js';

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
  toolCalls: AccumulatedToolCall[];
  finishReason: string | null;
}

interface StreamChunkPayload {
  error?: { message?: string };
  choices?: Array<{
    delta?: {
      content?: string | null;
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
    finish_reason?: string | null;
  }>;
}

/**
 * Parses an OpenAI-compatible SSE stream (from LiteLLM), invoking onTextDelta
 * incrementally and accumulating fragmented delta.tool_calls by index.
 */
export async function parseLiteLLMStream(
  body: ReadableStream<Uint8Array>,
  onTextDelta?: (delta: string) => void,
): Promise<LiteLLMStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let finishReason: string | null = null;
  const toolCallsByIndex = new Map<number, AccumulatedToolCall>();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith('data:')) return;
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

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content;
      onTextDelta?.(delta.content);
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
    buffer += decoder.decode(value, { stream: true });

    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      processLine(line);
      newlineIdx = buffer.indexOf('\n');
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) {
      processLine(line);
    }
  }

  const toolCalls = Array.from(toolCallsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);

  return { content, toolCalls, finishReason };
}

export async function callLiteLLMChatStream(params: {
  model: string;
  messages: OpenAIChatMessage[];
  tools: OpenAIToolSchema[];
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
}): Promise<LiteLLMStreamResult> {
  const cfg = getLiteLLMConfig();
  if (!cfg.isConfigured) {
    throw new Error(
      'LiteLLM yapılandırılmamış. Lütfen .env dosyasında LITELLM_BASE_URL ve LITELLM_API_KEY alanlarını doldurun.',
    );
  }

  const body: Record<string, unknown> = {
    model: params.model || cfg.defaultModel,
    messages: params.messages,
    stream: true,
    temperature: 0.2,
  };
  if (params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = 'auto';
  }

  const res = await onPremFetch(`${cfg.apiBase}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    timeoutMs: 180_000,
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `LiteLLM HTTP ${res.status} ${res.statusText}: ${errText.slice(0, 500)}`,
    );
  }

  if (!res.body) {
    throw new Error('LiteLLM yanıt gövdesi boş döndü.');
  }

  return parseLiteLLMStream(res.body as unknown as ReadableStream<Uint8Array>, params.onTextDelta);
}

export async function fetchLiteLLMModels(): Promise<{
  models: string[];
  source: 'litellm' | 'fallback';
  configured: boolean;
  defaultModel: string;
}> {
  const cfg = getLiteLLMConfig();
  if (!cfg.isConfigured) {
    return {
      models: cfg.configuredModels,
      source: 'fallback',
      configured: false,
      defaultModel: cfg.defaultModel,
    };
  }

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
    return {
      models: merged,
      source: 'litellm',
      configured: true,
      defaultModel: cfg.defaultModel,
    };
  } catch {
    return {
      models: cfg.configuredModels,
      source: 'fallback',
      configured: true,
      defaultModel: cfg.defaultModel,
    };
  }
}
