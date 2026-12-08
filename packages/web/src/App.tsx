import type {
  AppSettings,
  ApprovalMode,
  ChatMessage,
  ConversationSummary,
  LlmProvider,
  McpServerInfo,
  ModelOption,
  NoteCategory,
  UserNote,
} from '@by-assistant/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import {
  applyStreamEvent,
  clearConversationError,
  createInitialMultiChatState,
  finishConversationRun,
  removeConversationState,
  setConversationMessages,
  startConversationRun,
  type MultiChatState,
} from './chatState.js';
import { ChatView } from './components/ChatView.js';
import { HeaderBar } from './components/HeaderBar.js';
import { McpStatusModal } from './components/McpStatusModal.js';
import { NotesPromptModal } from './components/NotesPromptModal.js';
import { Sidebar } from './components/Sidebar.js';

export function App() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [chatState, setChatState] = useState<MultiChatState>(createInitialMultiChatState);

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
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [notesModalOpen, setNotesModalOpen] = useState(false);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const selectRequestSeqRef = useRef<Map<string, number>>(new Map());

  const loadConversationMessages = useCallback(async (id: string) => {
    if (abortControllersRef.current.has(id)) {
      return;
    }
    const nextSeq = (selectRequestSeqRef.current.get(id) ?? 0) + 1;
    selectRequestSeqRef.current.set(id, nextSeq);

    const conv = await getConversation(id);
    if (selectRequestSeqRef.current.get(id) !== nextSeq) {
      return;
    }
    setChatState((prev) =>
      setConversationMessages(prev, conv.id, conv.messages, { preserveIfRunning: true }),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [convs, cfg, modelInfo, notesList, mcpInfo] = await Promise.all([
          getConversations(),
          getSettings(),
          getModels(),
          getNotes(),
          getMcpServers(),
        ]);
        if (cancelled) return;
        setConversations(convs);
        setSettings(cfg.settings);
        setModelOptions(modelInfo.modelOptions);
        setLitellmConfigured(modelInfo.configured);
        setCopilotAvailable(modelInfo.providers.copilot.available);
        setNotes(notesList);
        setServers(mcpInfo.servers);
        setActiveProvider(mcpInfo.activeProvider);

        if (convs.length > 0) {
          const firstId = convs[0].id;
          setActiveConvId(firstId);
          await loadConversationMessages(firstId);
        }
      } catch (err) {
        if (!cancelled) {
          setGlobalError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadConversationMessages]);

  const handleSelectConversation = async (id: string) => {
    setGlobalError(null);
    setActiveConvId(id);
    setChatState((prev) => clearConversationError(prev, id));
    try {
      await loadConversationMessages(id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChatState((prev) => finishConversationRun(prev, id, msg));
    }
  };

  const handleNewConversation = async () => {
    setGlobalError(null);
    const conv = await createConversation();
    setActiveConvId(conv.id);
    setChatState((prev) => setConversationMessages(prev, conv.id, []));
    setConversations(await getConversations());
  };

  const handleDeleteConversation = async (id: string) => {
    const running = chatState.streamsByConv[id];
    if (running?.runId) {
      await cancelChatRun(running.runId).catch(() => {});
    }
    abortControllersRef.current.get(id)?.abort();
    abortControllersRef.current.delete(id);

    await deleteConversation(id);
    setChatState((prev) => removeConversationState(prev, id));

    const updated = await getConversations();
    setConversations(updated);
    if (activeConvId === id) {
      if (updated.length > 0) {
        const nextId = updated[0].id;
        setActiveConvId(nextId);
        await loadConversationMessages(nextId);
      } else {
        setActiveConvId(null);
      }
    }
  };

  const handleSendMessage = async (text: string) => {
    setGlobalError(null);
    let targetConvId = activeConvId;
    if (!targetConvId) {
      const conv = await createConversation();
      targetConvId = conv.id;
      setActiveConvId(targetConvId);
      setConversations(await getConversations());
    }

    if (abortControllersRef.current.has(targetConvId)) {
      return;
    }

    const nonce = Math.random().toString(36).slice(2, 8);
    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}-${nonce}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };

    const draftAssistant: ChatMessage = {
      id: `stream-${Date.now()}-${nonce}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      toolCalls: [],
    };

    setChatState((prev) =>
      startConversationRun(prev, targetConvId, optimisticUser, draftAssistant),
    );

    const controller = new AbortController();
    abortControllersRef.current.set(targetConvId, controller);
    let receivedTerminalEvent = false;

    try {
      await streamChat(
        { conversationId: targetConvId, message: text, model: settings.activeModel },
        (event) => {
          setChatState((prev) => applyStreamEvent(prev, targetConvId, event));
          if (event.type === 'done') {
            receivedTerminalEvent = true;
            Promise.all([getConversations(), getNotes()])
              .then(([c, n]) => {
                setConversations(c);
                setNotes(n);
              })
              .catch(() => {});
          } else if (event.type === 'error') {
            receivedTerminalEvent = true;
            getConversation(targetConvId)
              .then((c) => {
                setChatState((prev) =>
                  setConversationMessages(prev, targetConvId, c.messages, {
                    preserveIfRunning: true,
                  }),
                );
              })
              .catch(() => {});
          }
        },
        controller.signal,
      );

      if (!receivedTerminalEvent && !controller.signal.aborted) {
        setChatState((prev) =>
          finishConversationRun(
            prev,
            targetConvId,
            'Sunucu bağlantısı yanıt tamamlanmadan kapandı. Lütfen sunucu terminal loglarını kontrol edin.',
          ),
        );
        getConversation(targetConvId)
          .then((c) => {
            setChatState((prev) =>
              setConversationMessages(prev, targetConvId, c.messages, {
                preserveIfRunning: true,
              }),
            );
          })
          .catch(() => {});
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        setChatState((prev) => finishConversationRun(prev, targetConvId, msg));
      }
    } finally {
      if (abortControllersRef.current.get(targetConvId) === controller) {
        abortControllersRef.current.delete(targetConvId);
      }
      setChatState((prev) => finishConversationRun(prev, targetConvId));
    }
  };

  const handleStopRun = async () => {
    if (!activeConvId) return;
    const activeRun = chatState.streamsByConv[activeConvId];
    if (activeRun?.runId) {
      await cancelChatRun(activeRun.runId).catch(() => {});
    }
    abortControllersRef.current.get(activeConvId)?.abort();
  };

  const handleApprovalDecision = async (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => {
    const targetRunId = activeConvId
      ? chatState.streamsByConv[activeConvId]?.runId
      : null;
    if (!targetRunId) return;
    await submitApproval(targetRunId, {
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

  const activeMessages = activeConvId
    ? (chatState.messagesByConv[activeConvId] ?? [])
    : [];
  const activeRunState = activeConvId
    ? chatState.streamsByConv[activeConvId]
    : undefined;
  const activeErrorBanner =
    (activeConvId ? chatState.errorsByConv[activeConvId] : null) ?? globalError;

  const runningConversationIds = useMemo(
    () => new Set(Object.keys(chatState.streamsByConv)),
    [chatState.streamsByConv],
  );
  const approvalPendingConversationIds = useMemo(
    () =>
      new Set(
        Object.entries(chatState.streamsByConv)
          .filter(([, run]) => Boolean(run.pendingApproval))
          .map(([id]) => id),
      ),
    [chatState.streamsByConv],
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConvId}
        runningConversationIds={runningConversationIds}
        approvalPendingConversationIds={approvalPendingConversationIds}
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
          conversationId={activeConvId}
          messages={activeMessages}
          streamingMessage={activeRunState?.streamingMessage ?? null}
          pendingApproval={activeRunState?.pendingApproval ?? null}
          isBusy={Boolean(activeRunState)}
          errorBanner={activeErrorBanner}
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
