import type {
  AppSettings,
  ApprovalMode,
  ChatMessage,
  ConversationSummary,
  LlmProvider,
  McpServerInfo,
  ModelOption,
  NoteCategory,
  ToolCallTrace,
  UserNote,
} from '@by-assistant/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelChatRun,
  createConversation,
  createNote,
  deleteConversation,
  deleteNote,
  getConversation,
  getConversations,
  getMcpServers,
  getModels,
  getNotes,
  getSettings,
  reconnectMcpServer,
  setMcpCopilotAccess,
  streamChat,
  submitApproval,
  toggleAllMcpServers,
  toggleMcpServer,
  updateNote,
  updateSettings,
} from './api.js';
import { ChatView } from './components/ChatView.js';
import { HeaderBar } from './components/HeaderBar.js';
import { McpStatusModal } from './components/McpStatusModal.js';
import { NotesPromptModal } from './components/NotesPromptModal.js';
import { Sidebar } from './components/Sidebar.js';

export function App() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const [settings, setSettings] = useState<AppSettings>({
    systemPrompt: '',
    approvalMode: 'ask',
    activeModel: 'gpt-4o',
  });
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [litellmConfigured, setLitellmConfigured] = useState(true);
  const [copilotAvailable, setCopilotAvailable] = useState(false);
  const [activeProvider, setActiveProvider] = useState<LlmProvider>('litellm');
  const [notes, setNotes] = useState<UserNote[]>([]);
  const [servers, setServers] = useState<McpServerInfo[]>([]);

  const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
  const [pendingApproval, setPendingApproval] = useState<{
    approvalId: string;
    toolCall: ToolCallTrace;
  } | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [notesModalOpen, setNotesModalOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const refreshAll = useCallback(async () => {
    const [convs, cfg, modelInfo, notesList, mcpInfo] = await Promise.all([
      getConversations(),
      getSettings(),
      getModels(),
      getNotes(),
      getMcpServers(),
    ]);
    setConversations(convs);
    setSettings(cfg.settings);
    setModelOptions(modelInfo.modelOptions);
    setLitellmConfigured(modelInfo.configured);
    setCopilotAvailable(modelInfo.providers.copilot.available);
    setNotes(notesList);
    setServers(mcpInfo.servers);
    setActiveProvider(mcpInfo.activeProvider);

    if (convs.length > 0 && !activeConvId) {
      const first = await getConversation(convs[0].id);
      setActiveConvId(first.id);
      setMessages(first.messages);
    }
  }, [activeConvId]);

  useEffect(() => {
    refreshAll().catch((err) => {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    });
  }, [refreshAll]);

  const handleSelectConversation = async (id: string) => {
    setErrorBanner(null);
    const conv = await getConversation(id);
    setActiveConvId(conv.id);
    setMessages(conv.messages);
  };

  const handleNewConversation = async () => {
    setErrorBanner(null);
    const conv = await createConversation();
    setActiveConvId(conv.id);
    setMessages([]);
    setConversations(await getConversations());
  };

  const handleDeleteConversation = async (id: string) => {
    await deleteConversation(id);
    const updated = await getConversations();
    setConversations(updated);
    if (activeConvId === id) {
      if (updated.length > 0) {
        const next = await getConversation(updated[0].id);
        setActiveConvId(next.id);
        setMessages(next.messages);
      } else {
        setActiveConvId(null);
        setMessages([]);
      }
    }
  };

  const handleSendMessage = async (text: string) => {
    setErrorBanner(null);
    let convId = activeConvId;
    if (!convId) {
      const conv = await createConversation();
      convId = conv.id;
      setActiveConvId(convId);
      setConversations(await getConversations());
    }

    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const draftAssistant: ChatMessage = {
      id: `stream-${Date.now()}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      toolCalls: [],
    };
    setStreamingMessage(draftAssistant);

    const controller = new AbortController();
    abortRef.current = controller;
    let receivedTerminalEvent = false;

    try {
      await streamChat(
        { conversationId: convId, message: text, model: settings.activeModel },
        (event) => {
          switch (event.type) {
            case 'run_started':
              setActiveRunId(event.runId);
              break;
            case 'text_delta':
              setStreamingMessage((prev) =>
                prev ? { ...prev, content: prev.content + event.delta } : prev,
              );
              break;
            case 'tool_start':
              setStreamingMessage((prev) => {
                if (!prev) return prev;
                return {
                  ...prev,
                  toolCalls: [...(prev.toolCalls ?? []), event.toolCall],
                };
              });
              break;
            case 'tool_approval_required':
              setPendingApproval({
                approvalId: event.approvalId,
                toolCall: event.toolCall,
              });
              setStreamingMessage((prev) => {
                if (!prev) return prev;
                return {
                  ...prev,
                  toolCalls: (prev.toolCalls ?? []).map((tc) =>
                    tc.id === event.toolCall.id
                      ? { ...tc, status: 'pending_approval' }
                      : tc,
                  ),
                };
              });
              break;
            case 'tool_approval_resolved':
              setPendingApproval(null);
              setStreamingMessage((prev) => {
                if (!prev) return prev;
                return {
                  ...prev,
                  toolCalls: (prev.toolCalls ?? []).map((tc) =>
                    tc.id === event.toolCallId
                      ? {
                          ...tc,
                          status: event.decision === 'approve' ? 'running' : 'rejected',
                        }
                      : tc,
                  ),
                };
              });
              break;
            case 'tool_result':
              setStreamingMessage((prev) => {
                if (!prev) return prev;
                return {
                  ...prev,
                  toolCalls: (prev.toolCalls ?? []).map((tc) =>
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
                };
              });
              break;
            case 'ask_user':
              setStreamingMessage((prev) =>
                prev ? { ...prev, askUser: event.prompt } : prev,
              );
              break;
            case 'done':
              receivedTerminalEvent = true;
              setMessages((prev) => [...prev, event.message]);
              setStreamingMessage(null);
              setPendingApproval(null);
              setActiveRunId(null);
              // Refresh notes & conversations in case assistant__save_note ran or title updated
              Promise.all([getConversations(), getNotes()]).then(([c, n]) => {
                setConversations(c);
                setNotes(n);
              });
              break;
            case 'error':
              receivedTerminalEvent = true;
              setErrorBanner(event.error);
              setStreamingMessage(null);
              setPendingApproval(null);
              setActiveRunId(null);
              getConversation(convId!).then((c) => setMessages(c.messages)).catch(() => {});
              break;
          }
        },
        controller.signal,
      );
      if (!receivedTerminalEvent && !controller.signal.aborted) {
        setErrorBanner(
          'Sunucu bağlantısı yanıt tamamlanmadan kapandı. Lütfen sunucu terminal loglarını kontrol edin.',
        );
        getConversation(convId!).then((c) => setMessages(c.messages)).catch(() => {});
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setStreamingMessage(null);
      setPendingApproval(null);
      setActiveRunId(null);
      abortRef.current = null;
    }
  };

  const handleStopRun = async () => {
    if (activeRunId) {
      await cancelChatRun(activeRunId).catch(() => {});
    }
    abortRef.current?.abort();
  };

  const handleApprovalDecision = async (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => {
    if (!activeRunId) return;
    await submitApproval(activeRunId, {
      approvalId,
      decision,
      reason,
      switchToAuto,
    });
    if (switchToAuto) {
      setSettings((prev) => ({ ...prev, approvalMode: 'auto' }));
    }
  };

  const refreshMcp = useCallback(async () => {
    const info = await getMcpServers();
    setServers(info.servers);
    setActiveProvider(info.activeProvider);
  }, []);

  const handleChangeModel = async (activeModel: string) => {
    const updated = await updateSettings({ activeModel });
    setSettings(updated);
    await refreshMcp();
  };

  const handleChangeApprovalMode = async (approvalMode: ApprovalMode) => {
    const updated = await updateSettings({ approvalMode });
    setSettings(updated);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConvId}
        activeNotesCount={notes.filter((n) => n.enabled).length}
        servers={servers}
        onSelectConversation={handleSelectConversation}
        onNewConversation={handleNewConversation}
        onDeleteConversation={handleDeleteConversation}
        onOpenNotesModal={() => setNotesModalOpen(true)}
        onOpenMcpModal={() => setMcpModalOpen(true)}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <HeaderBar
          modelOptions={modelOptions}
          activeModel={settings.activeModel}
          litellmConfigured={litellmConfigured}
          copilotAvailable={copilotAvailable}
          approvalMode={settings.approvalMode}
          onChangeModel={handleChangeModel}
          onChangeApprovalMode={handleChangeApprovalMode}
        />

        <ChatView
          messages={messages}
          streamingMessage={streamingMessage}
          pendingApproval={pendingApproval}
          isBusy={Boolean(streamingMessage)}
          errorBanner={errorBanner}
          onSendMessage={handleSendMessage}
          onStopRun={handleStopRun}
          onApprovalDecision={handleApprovalDecision}
        />
      </main>

      <NotesPromptModal
        open={notesModalOpen}
        settings={settings}
        notes={notes}
        onClose={() => setNotesModalOpen(false)}
        onSaveSystemPrompt={async (systemPrompt) => {
          const updated = await updateSettings({ systemPrompt });
          setSettings(updated);
        }}
        onResetSystemPrompt={async () => {
          const updated = await updateSettings({ resetSystemPrompt: true });
          setSettings(updated);
        }}
        onToggleAutoLearn={async (autoLearn) => {
          const updated = await updateSettings({ autoLearn });
          setSettings(updated);
        }}
        onCreateNote={async (input: {
          title: string;
          category: NoteCategory;
          content: string;
          enabled: boolean;
          tags?: string[];
          pinned?: boolean;
        }) => {
          await createNote(input);
          setNotes(await getNotes());
        }}
        onUpdateNote={async (id, patch) => {
          await updateNote(id, patch);
          setNotes(await getNotes());
        }}
        onDeleteNote={async (id) => {
          await deleteNote(id);
          setNotes(await getNotes());
        }}
      />

      <McpStatusModal
        open={mcpModalOpen}
        activeProvider={activeProvider}
        servers={servers}
        onClose={() => setMcpModalOpen(false)}
        onReconnect={async (serverId) => {
          await reconnectMcpServer(serverId);
          await refreshMcp();
        }}
        onToggleServer={async (serverId, enabled) => {
          await toggleMcpServer(serverId, enabled);
          await refreshMcp();
        }}
        onToggleAllServers={async (enabled) => {
          setServers(await toggleAllMcpServers(enabled));
        }}
        onToggleCopilotAccess={async (serverId, allowed) => {
          await setMcpCopilotAccess(serverId, allowed);
          await refreshMcp();
        }}
      />
    </div>
  );
}
