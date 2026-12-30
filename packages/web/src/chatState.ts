import type {
  ChatMessage,
  ChatStreamEvent,
  ToolCallTrace,
} from '@by-assistant/shared';

export interface ConversationRunState {
  runId: string | null;
  streamingMessage: ChatMessage;
  pendingApproval: {
    approvalId: string;
    toolCall: ToolCallTrace;
  } | null;
}

export interface MultiChatState {
  messagesByConv: Record<string, ChatMessage[]>;
  streamsByConv: Record<string, ConversationRunState>;
  errorsByConv: Record<string, string | null>;
}

export function createInitialMultiChatState(): MultiChatState {
  return {
    messagesByConv: {},
    streamsByConv: {},
    errorsByConv: {},
  };
}

/**
 * Stores fetched messages for a conversation without clobbering optimistic local
 * messages if a stream is currently running for that same conversation.
 */
export function setConversationMessages(
  state: MultiChatState,
  convId: string,
  messages: ChatMessage[],
  opts?: { preserveIfRunning?: boolean },
): MultiChatState {
  if (opts?.preserveIfRunning && state.streamsByConv[convId]) {
    return state;
  }
  return {
    ...state,
    messagesByConv: {
      ...state.messagesByConv,
      [convId]: messages,
    },
  };
}

/**
 * Starts an isolated streaming run for a single conversation.
 */
export function startConversationRun(
  state: MultiChatState,
  convId: string,
  userMessage: ChatMessage,
  draftAssistant: ChatMessage,
  opts?: { truncateFromIndex?: number },
): MultiChatState {
  const existing = state.messagesByConv[convId] ?? [];
  const base =
    typeof opts?.truncateFromIndex === 'number' && opts.truncateFromIndex >= 0
      ? existing.slice(0, opts.truncateFromIndex)
      : existing;
  return {
    messagesByConv: {
      ...state.messagesByConv,
      [convId]: [...base, userMessage],
    },
    streamsByConv: {
      ...state.streamsByConv,
      [convId]: {
        runId: null,
        streamingMessage: draftAssistant,
        pendingApproval: null,
      },
    },
    errorsByConv: {
      ...state.errorsByConv,
      [convId]: null,
    },
  };
}

function updateRun(
  state: MultiChatState,
  convId: string,
  updater: (run: ConversationRunState) => ConversationRunState,
): MultiChatState {
  const current = state.streamsByConv[convId];
  if (!current) return state;
  return {
    ...state,
    streamsByConv: {
      ...state.streamsByConv,
      [convId]: updater(current),
    },
  };
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/**
 * Applies a single SSE stream event strictly to the target conversation's slice.
 */
export function applyStreamEvent(
  state: MultiChatState,
  convId: string,
  event: ChatStreamEvent,
): MultiChatState {
  switch (event.type) {
    case 'run_started':
      return updateRun(state, convId, (run) => ({
        ...run,
        runId: event.runId,
      }));

    case 'thinking_delta':
      return updateRun(state, convId, (run) => ({
        ...run,
        streamingMessage: {
          ...run.streamingMessage,
          thinking: (run.streamingMessage.thinking ?? '') + event.delta,
        },
      }));

    case 'promote_to_thinking':
      return updateRun(state, convId, (run) => {
        const interim = run.streamingMessage.content.trim();
        if (!interim) return run;
        const existingThinking = (run.streamingMessage.thinking ?? '').trim();
        return {
          ...run,
          streamingMessage: {
            ...run.streamingMessage,
            thinking: existingThinking ? `${existingThinking}\n\n${interim}` : interim,
            content: '',
          },
        };
      });

    case 'text_delta':
      return updateRun(state, convId, (run) => ({
        ...run,
        streamingMessage: {
          ...run.streamingMessage,
          content: run.streamingMessage.content + event.delta,
        },
      }));

    case 'tool_start':
      return updateRun(state, convId, (run) => ({
        ...run,
        streamingMessage: {
          ...run.streamingMessage,
          toolCalls: [...(run.streamingMessage.toolCalls ?? []), event.toolCall],
        },
      }));

    case 'tool_approval_required':
      return updateRun(state, convId, (run) => ({
        ...run,
        pendingApproval: {
          approvalId: event.approvalId,
          toolCall: event.toolCall,
        },
        streamingMessage: {
          ...run.streamingMessage,
          toolCalls: (run.streamingMessage.toolCalls ?? []).map((tc) =>
            tc.id === event.toolCall.id
              ? { ...tc, status: 'pending_approval' }
              : tc,
          ),
        },
      }));

    case 'tool_approval_resolved':
      return updateRun(state, convId, (run) => ({
        ...run,
        pendingApproval: null,
        streamingMessage: {
          ...run.streamingMessage,
          toolCalls: (run.streamingMessage.toolCalls ?? []).map((tc) =>
            tc.id === event.toolCallId
              ? {
                  ...tc,
                  status: event.decision === 'approve' ? 'running' : 'rejected',
                }
              : tc,
          ),
        },
      }));

    case 'tool_result':
      return updateRun(state, convId, (run) => ({
        ...run,
        streamingMessage: {
          ...run.streamingMessage,
          toolCalls: (run.streamingMessage.toolCalls ?? []).map((tc) =>
            tc.id === event.toolCallId
              ? {
                  ...tc,
                  status: event.status,
                  result: event.result,
                  error: event.error,
                  durationMs: event.durationMs,
                }
              : tc,
          ),
        },
      }));

    case 'ask_user':
      return updateRun(state, convId, (run) => ({
        ...run,
        streamingMessage: {
          ...run.streamingMessage,
          askUser: event.prompt,
        },
      }));

    case 'done': {
      const existing = state.messagesByConv[convId] ?? [];
      return {
        messagesByConv: {
          ...state.messagesByConv,
          [convId]: [...existing, event.message],
        },
        streamsByConv: omitKey(state.streamsByConv, convId),
        errorsByConv: {
          ...state.errorsByConv,
          [convId]: null,
        },
      };
    }

    case 'error':
      return {
        ...state,
        streamsByConv: omitKey(state.streamsByConv, convId),
        errorsByConv: {
          ...state.errorsByConv,
          [convId]: event.error,
        },
      };
  }
}

export function finishConversationRun(
  state: MultiChatState,
  convId: string,
  errorMessage?: string | null,
): MultiChatState {
  return {
    ...state,
    streamsByConv: omitKey(state.streamsByConv, convId),
    errorsByConv:
      errorMessage !== undefined
        ? { ...state.errorsByConv, [convId]: errorMessage }
        : state.errorsByConv,
  };
}

export function clearConversationError(
  state: MultiChatState,
  convId: string,
): MultiChatState {
  if (!state.errorsByConv[convId]) return state;
  return {
    ...state,
    errorsByConv: {
      ...state.errorsByConv,
      [convId]: null,
    },
  };
}

export function removeConversationState(
  state: MultiChatState,
  convId: string,
): MultiChatState {
  return {
    messagesByConv: omitKey(state.messagesByConv, convId),
    streamsByConv: omitKey(state.streamsByConv, convId),
    errorsByConv: omitKey(state.errorsByConv, convId),
  };
}
