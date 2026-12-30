import type {
  AgentMode,
  AppSettings,
  ApprovalMode,
  ChatMessage,
  ConversationSummary,
  CredentialsOverview,
  LlmProvider,
  McpServerInfo,
  ModelOption,
  NoteCategory,
  PromptTemplate,
  UserNote,
} from '@by-assistant/shared';
import {
  CheckCircle2,
  Columns2,
  Info,
  Loader2,
  Maximize2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelChatRun,
  createConversation,
  createNote,
  createTemplate,
  deleteConversation,
  deleteCredential,
  deleteNote,
  deleteTemplate,
  getConversation,
  getConversations,
  getCredentials,
  getMcpServers,
  getModels,
  getNotes,
  getSettings,
  getTemplates,
  importCredentialsFromEnv,
  reconnectMcpServer,
  saveCredentials,
  setMcpCopilotAccess,
  streamChat,
  submitApproval,
  toggleAllMcpServers,
  toggleAllMcpServerTools,
  toggleMcpServer,
  toggleMcpTool,
  updateNote,
  updateSettings,
  updateTemplate,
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
import { AgentWorkflowMap } from './components/AgentWorkflowMap.js';
import { ChatView } from './components/ChatView.js';
import { CredentialsModal } from './components/CredentialsModal.js';
import { HeaderBar } from './components/HeaderBar.js';
import { McpStatusModal } from './components/McpStatusModal.js';
import { NotesPromptModal } from './components/NotesPromptModal.js';
import { CONV_DRAG_MIME, Sidebar } from './components/Sidebar.js';
import { TemplatesModal } from './components/TemplatesModal.js';
import {
  closeSplitPane,
  createInitialSplitLayout,
  MAX_SPLIT_PANES,
  maximizeSplitPane,
  openConversationInSplit,
  removeConversationFromLayout,
  selectConversationInLayout,
  setPaneConversation,
  type SplitLayoutState,
} from './splitLayout.js';

const SIDEBAR_STORAGE_KEY = 'by-assistant:sidebar-collapsed';

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

export function App() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [splitLayout, setSplitLayout] = useState<SplitLayoutState>(createInitialSplitLayout);
  const [draggingConvId, setDraggingConvId] = useState<string | null>(null);
  const [dragHoverPaneIndex, setDragHoverPaneIndex] = useState<number | null>(null);
  const [chatState, setChatState] = useState<MultiChatState>(createInitialMultiChatState);
  const [viewMode, setViewMode] = useState<'chat' | 'map'>('chat');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
      return window.innerWidth < 768;
    } catch {
      return false;
    }
  });
  const [toast, setToast] = useState<ToastState | null>(null);

  const activeConvId = splitLayout.paneIds[splitLayout.focusedIndex] ?? null;

  const [settings, setSettings] = useState<AppSettings>({
    systemPrompt: '',
    approvalMode: 'ask',
    activeModel: 'gpt-4o',
    agentMode: 'single',
    subagentModel: '',
  });
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [litellmConfigured, setLitellmConfigured] = useState(true);
  const [copilotAvailable, setCopilotAvailable] = useState(false);
  const [activeProvider, setActiveProvider] = useState<LlmProvider>('litellm');
  const [notes, setNotes] = useState<UserNote[]>([]);
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [credentialsOverview, setCredentialsOverview] = useState<CredentialsOverview | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [notesModalOpen, setNotesModalOpen] = useState(false);
  const [credentialsModalOpen, setCredentialsModalOpen] = useState(false);
  const [credentialsInitialQuery, setCredentialsInitialQuery] = useState('');
  const [mcpModalOpen, setMcpModalOpen] = useState(false);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const selectRequestSeqRef = useRef<Map<string, number>>(new Map());
  const loadedConvUpdatedAtRef = useRef<Map<string, string>>(new Map());
  const conversationsRef = useRef<ConversationSummary[]>([]);
  conversationsRef.current = conversations;

  const showToast = useCallback(
    (message: string, tone: ToastState['tone'] = 'info') => {
      setToast({ id: Date.now(), message, tone });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Global keyboard shortcuts: Alt+M toggles Chat <-> Map, Ctrl/Cmd+B toggles Sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        setViewMode((v) => (v === 'chat' ? 'map' : 'chat'));
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  const loadConversationMessages = useCallback(
    async (id: string, options?: { force?: boolean }) => {
      if (abortControllersRef.current.has(id)) {
        return;
      }
      if (!options?.force) {
        const cachedUpdatedAt = loadedConvUpdatedAtRef.current.get(id);
        const summaryUpdatedAt = conversationsRef.current.find((c) => c.id === id)?.updatedAt;
        if (cachedUpdatedAt && summaryUpdatedAt && cachedUpdatedAt === summaryUpdatedAt) {
          return;
        }
      }
      const nextSeq = (selectRequestSeqRef.current.get(id) ?? 0) + 1;
      selectRequestSeqRef.current.set(id, nextSeq);

      const conv = await getConversation(id);
      if (selectRequestSeqRef.current.get(id) !== nextSeq) {
        return;
      }
      loadedConvUpdatedAtRef.current.set(conv.id, conv.updatedAt);
      setChatState((prev) =>
        setConversationMessages(prev, conv.id, conv.messages, { preserveIfRunning: true }),
      );
    },
    [],
  );

  const refreshModels = useCallback(async () => {
    try {
      const modelInfo = await getModels();
      setModelOptions(modelInfo.modelOptions);
      setLitellmConfigured(modelInfo.configured);
      setCopilotAvailable(modelInfo.providers.copilot.available);
    } catch {
      // ignore transient model fetch errors
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Fetch models independently so a slow LiteLLM /models upstream never blocks initial paint
    getModels()
      .then((modelInfo) => {
        if (cancelled) return;
        setModelOptions(modelInfo.modelOptions);
        setLitellmConfigured(modelInfo.configured);
        setCopilotAvailable(modelInfo.providers.copilot.available);
      })
      .catch(() => {});

    (async () => {
      try {
        const [convs, cfg, notesList, templatesList, mcpInfo, credsInfo] = await Promise.all([
          getConversations(),
          getSettings(),
          getNotes(),
          getTemplates(),
          getMcpServers(),
          getCredentials().catch(() => null),
        ]);
        if (cancelled) return;
        conversationsRef.current = convs;
        setConversations(convs);
        setSettings(cfg.settings);
        setNotes(notesList);
        setTemplates(templatesList);
        setServers(mcpInfo.servers);
        setActiveProvider(mcpInfo.activeProvider);
        if (credsInfo) {
          setCredentialsOverview(credsInfo);
        }

        if (convs.length > 0) {
          const firstId = convs[0].id;
          setSplitLayout({ paneIds: [firstId], focusedIndex: 0 });
          await loadConversationMessages(firstId, { force: true });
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

  const handleSelectConversation = useCallback(
    async (id: string) => {
      setGlobalError(null);
      setSplitLayout((prev) => selectConversationInLayout(prev, id));
      setChatState((prev) => clearConversationError(prev, id));
      try {
        await loadConversationMessages(id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setChatState((prev) => finishConversationRun(prev, id, msg));
      }
    },
    [loadConversationMessages],
  );

  const handleOpenInSplit = useCallback(
    async (id: string, targetPaneIndex?: number) => {
      setGlobalError(null);
      setViewMode('chat');
      setSplitLayout((prev) => openConversationInSplit(prev, id, targetPaneIndex));
      setChatState((prev) => clearConversationError(prev, id));
      try {
        await loadConversationMessages(id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setChatState((prev) => finishConversationRun(prev, id, msg));
      }
    },
    [loadConversationMessages],
  );

  const handleNewConversation = useCallback(async () => {
    setGlobalError(null);
    try {
      const conv = await createConversation();
      loadedConvUpdatedAtRef.current.set(conv.id, conv.updatedAt);
      setSplitLayout((prev) => selectConversationInLayout(prev, conv.id));
      setChatState((prev) => setConversationMessages(prev, conv.id, []));
      setConversations(await getConversations());
      showToast('Yeni sohbet oluşturuldu.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setGlobalError(msg);
      showToast(msg, 'error');
    }
  }, [showToast]);

  const streamsByConvRef = useRef(chatState.streamsByConv);
  streamsByConvRef.current = chatState.streamsByConv;
  const splitLayoutRef = useRef(splitLayout);
  splitLayoutRef.current = splitLayout;

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      try {
        const running = streamsByConvRef.current[id];
        if (running?.runId) {
          await cancelChatRun(running.runId).catch(() => {});
        }
        abortControllersRef.current.get(id)?.abort();
        abortControllersRef.current.delete(id);
        loadedConvUpdatedAtRef.current.delete(id);

        await deleteConversation(id);
        setChatState((prev) => removeConversationState(prev, id));

        const updated = await getConversations();
        conversationsRef.current = updated;
        setConversations(updated);
        const fallbackId = updated.length > 0 ? updated[0].id : null;
        const currentLayout = splitLayoutRef.current;
        const wasSinglePaneDeleted =
          currentLayout.paneIds.length === 1 && currentLayout.paneIds[0] === id;
        setSplitLayout((prev) => removeConversationFromLayout(prev, id, fallbackId));
        if (wasSinglePaneDeleted && fallbackId) {
          await loadConversationMessages(fallbackId);
        }
        showToast('Sohbet silindi.', 'info');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
      }
    },
    [loadConversationMessages, showToast],
  );

  const handleSendMessage = async (
    paneConvId: string | null,
    paneIndex: number,
    text: string,
    editTarget?: { messageId: string; messageIndex: number },
  ) => {
    setGlobalError(null);
    let targetConvId = paneConvId;
    if (!targetConvId) {
      try {
        const conv = await createConversation();
        targetConvId = conv.id;
        loadedConvUpdatedAtRef.current.set(conv.id, conv.updatedAt);
        setSplitLayout((prev) => setPaneConversation(prev, paneIndex, targetConvId));
        setConversations(await getConversations());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
        return;
      }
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
      startConversationRun(
        prev,
        targetConvId,
        optimisticUser,
        draftAssistant,
        editTarget ? { truncateFromIndex: editTarget.messageIndex } : undefined,
      ),
    );

    const controller = new AbortController();
    abortControllersRef.current.set(targetConvId, controller);
    let receivedTerminalEvent = false;

    // Coalesce high-frequency thinking_delta / text_delta events into frame-paced updates while preserving exact order
    let pendingThinkingDelta = '';
    let pendingDelta = '';
    let flushRafId: number | null = null;
    let flushTimerId: number | null = null;
    const cancelScheduledFlush = () => {
      if (flushRafId !== null) {
        window.cancelAnimationFrame(flushRafId);
        flushRafId = null;
      }
      if (flushTimerId !== null) {
        window.clearTimeout(flushTimerId);
        flushTimerId = null;
      }
    };
    const flushPendingDelta = () => {
      cancelScheduledFlush();
      if (!pendingThinkingDelta && !pendingDelta) return;
      const thinkingChunk = pendingThinkingDelta;
      const textChunk = pendingDelta;
      pendingThinkingDelta = '';
      pendingDelta = '';
      setChatState((prev) => {
        let next = prev;
        if (thinkingChunk) {
          next = applyStreamEvent(next, targetConvId, {
            type: 'thinking_delta',
            delta: thinkingChunk,
          });
        }
        if (textChunk) {
          next = applyStreamEvent(next, targetConvId, {
            type: 'text_delta',
            delta: textChunk,
          });
        }
        return next;
      });
    };
    const scheduleDeltaFlush = () => {
      if (flushRafId !== null || flushTimerId !== null) return;
      flushRafId = window.requestAnimationFrame(() => {
        flushPendingDelta();
      });
      // Fallback timer ensures deltas still flush promptly when tab is backgrounded
      flushTimerId = window.setTimeout(() => {
        flushPendingDelta();
      }, 32);
    };

    try {
      await streamChat(
        {
          conversationId: targetConvId,
          message: text,
          model: settings.activeModel,
          ...(editTarget
            ? {
                editFromMessageId: editTarget.messageId,
                editFromIndex: editTarget.messageIndex,
              }
            : {}),
        },
        (event) => {
          if (event.type === 'thinking_delta') {
            pendingThinkingDelta += event.delta;
            scheduleDeltaFlush();
            return;
          }
          if (event.type === 'text_delta') {
            pendingDelta += event.delta;
            scheduleDeltaFlush();
            return;
          }

          flushPendingDelta();
          setChatState((prev) => applyStreamEvent(prev, targetConvId, event));
          if (event.type === 'done') {
            receivedTerminalEvent = true;
            loadedConvUpdatedAtRef.current.delete(targetConvId);
            const notesChanged = Boolean(
              event.message.toolCalls?.some(
                (tc) =>
                  tc.serverId === 'assistant' &&
                  (tc.toolName === 'save_note' || tc.toolName === 'delete_note'),
              ),
            );
            getConversations()
              .then((c) => {
                conversationsRef.current = c;
                setConversations(c);
                const latest = c.find((item) => item.id === targetConvId);
                if (latest) {
                  loadedConvUpdatedAtRef.current.set(latest.id, latest.updatedAt);
                }
              })
              .catch(() => {});
            if (notesChanged) {
              getNotes()
                .then((n) => setNotes(n))
                .catch(() => {});
            }
          } else if (event.type === 'error') {
            receivedTerminalEvent = true;
            loadedConvUpdatedAtRef.current.delete(targetConvId);
            getConversation(targetConvId)
              .then((c) => {
                loadedConvUpdatedAtRef.current.set(c.id, c.updatedAt);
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

      flushPendingDelta();

      if (!receivedTerminalEvent && !controller.signal.aborted) {
        loadedConvUpdatedAtRef.current.delete(targetConvId);
        setChatState((prev) =>
          finishConversationRun(
            prev,
            targetConvId,
            'Sunucu bağlantısı yanıt tamamlanmadan kapandı. Lütfen sunucu terminal loglarını kontrol edin.',
          ),
        );
        getConversation(targetConvId)
          .then((c) => {
            loadedConvUpdatedAtRef.current.set(c.id, c.updatedAt);
            setChatState((prev) =>
              setConversationMessages(prev, targetConvId, c.messages, {
                preserveIfRunning: true,
              }),
            );
          })
          .catch(() => {});
      }
    } catch (err) {
      flushPendingDelta();
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        setChatState((prev) => finishConversationRun(prev, targetConvId, msg));
      }
    } finally {
      cancelScheduledFlush();
      if (abortControllersRef.current.get(targetConvId) === controller) {
        abortControllersRef.current.delete(targetConvId);
      }
      setChatState((prev) => finishConversationRun(prev, targetConvId));
    }
  };

  const handleStopRun = async (convId: string | null) => {
    if (!convId) return;
    const activeRun = chatState.streamsByConv[convId];
    if (activeRun?.runId) {
      await cancelChatRun(activeRun.runId).catch(() => {});
    }
    abortControllersRef.current.get(convId)?.abort();
  };

  const handleApprovalDecision = async (
    convId: string | null,
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => {
    const targetRunId = convId ? chatState.streamsByConv[convId]?.runId : null;
    if (!targetRunId) return;
    await submitApproval(targetRunId, {
      approvalId,
      decision,
      reason,
      switchToAuto,
    });
    if (switchToAuto) {
      setSettings((prev) => ({ ...prev, approvalMode: 'auto' }));
      showToast('Otomatik onay modu etkinleştirildi.', 'info');
    }
  };

  const refreshMcp = useCallback(async () => {
    const info = await getMcpServers();
    setServers(info.servers);
    setActiveProvider(info.activeProvider);
  }, []);

  const handleToggleMcpTool = useCallback(
    async (serverId: string, toolName: string, enabled: boolean) => {
      try {
        const updated = await toggleMcpTool(serverId, toolName, enabled);
        setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg, 'error');
        throw err;
      }
    },
    [showToast],
  );

  const handleToggleAllServerTools = useCallback(
    async (serverId: string, enabled: boolean) => {
      try {
        const updated = await toggleAllMcpServerTools(serverId, enabled);
        setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        showToast(
          enabled
            ? `${updated.label}: tüm araçlar açıldı.`
            : `${updated.label}: tüm araçlar kapatıldı.`,
          'info',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg, 'error');
        throw err;
      }
    },
    [showToast],
  );

  const handleChangeModel = useCallback(
    async (activeModel: string) => {
      try {
        const updated = await updateSettings({ activeModel });
        setSettings(updated);
        await refreshMcp();
        showToast(`Model değiştirildi: ${activeModel}`, 'success');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
      }
    },
    [refreshMcp, showToast],
  );

  const handleChangeAgentMode = useCallback(
    async (agentMode: AgentMode) => {
      try {
        const updated = await updateSettings({ agentMode });
        setSettings(updated);
        showToast(
          agentMode === 'orchestrator'
            ? 'Orkestratör modu etkinleştirildi.'
            : 'Tek model moduna geçildi.',
          'info',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
      }
    },
    [showToast],
  );

  const handleChangeSubagentModel = useCallback(
    async (subagentModel: string) => {
      try {
        const updated = await updateSettings({ subagentModel });
        setSettings(updated);
        showToast(`Alt model değiştirildi: ${subagentModel}`, 'success');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
      }
    },
    [showToast],
  );

  const handleChangeApprovalMode = useCallback(
    async (approvalMode: ApprovalMode) => {
      try {
        const updated = await updateSettings({ approvalMode });
        setSettings(updated);
        showToast(
          approvalMode === 'auto'
            ? 'Yazma onayı: Otomatik mod.'
            : 'Yazma onayı: Onay sor modu.',
          'info',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setGlobalError(msg);
        showToast(msg, 'error');
      }
    },
    [showToast],
  );

  const conversationTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of conversations) {
      map.set(c.id, c.title);
    }
    return map;
  }, [conversations]);

  const runningConvKey = Object.keys(chatState.streamsByConv).sort().join('\0');
  const runningConversationIds = useMemo(
    () => new Set(runningConvKey ? runningConvKey.split('\0') : []),
    [runningConvKey],
  );
  const approvalConvKey = Object.entries(chatState.streamsByConv)
    .filter(([, run]) => Boolean(run.pendingApproval))
    .map(([id]) => id)
    .sort()
    .join('\0');
  const approvalPendingConversationIds = useMemo(
    () => new Set(approvalConvKey ? approvalConvKey.split('\0') : []),
    [approvalConvKey],
  );
  const activeToolCallsCount = useMemo(
    () =>
      Object.values(chatState.streamsByConv).reduce(
        (sum, run) =>
          sum +
          (run.streamingMessage.toolCalls ?? []).filter((tc) => tc.status === 'running')
            .length,
        0,
      ),
    [chatState.streamsByConv],
  );

  const handleOpenTemplatesModal = useCallback(() => setTemplatesModalOpen(true), []);
  const handleOpenNotesModal = useCallback(() => setNotesModalOpen(true), []);
  const handleOpenMcpModal = useCallback(() => setMcpModalOpen(true), []);
  const handleOpenCredentialsModal = useCallback((initialQuery = '') => {
    setCredentialsInitialQuery(initialQuery);
    setCredentialsModalOpen(true);
  }, []);
  const handleOpenCredentialsFromSidebar = useCallback(() => {
    setCredentialsInitialQuery('');
    setCredentialsModalOpen(true);
  }, []);

  const handleSaveCredentials = useCallback(
    async (entries: Record<string, string>) => {
      try {
        const res = await saveCredentials(entries);
        setCredentialsOverview(res.overview);
        await refreshMcp();
        if ('LITELLM_API_KEY' in entries) {
          await refreshModels();
        }
        const reconnectedNote =
          res.reconnectedServers.length > 0
            ? ` (yeniden bağlandı: ${res.reconnectedServers.join(', ')})`
            : '';
        showToast(
          `${res.savedKeys.length} kimlik bilgisi kasaya kaydedildi${reconnectedNote}.`,
          'success',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg, 'error');
        throw err;
      }
    },
    [refreshMcp, refreshModels, showToast],
  );

  const handleDeleteCredential = useCallback(
    async (key: string) => {
      try {
        const res = await deleteCredential(key);
        setCredentialsOverview(res.overview);
        await refreshMcp();
        if (key === 'LITELLM_API_KEY') {
          await refreshModels();
        }
        showToast(`${key} kasadan silindi.`, 'info');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg, 'error');
        throw err;
      }
    },
    [refreshMcp, refreshModels, showToast],
  );

  const handleImportCredentialsFromEnv = useCallback(
    async (scrubEnvFile: boolean) => {
      try {
        const res = await importCredentialsFromEnv(scrubEnvFile);
        setCredentialsOverview(res.overview);
        await refreshMcp();
        await refreshModels();
        const scrubNote =
          res.scrubbedKeys.length > 0
            ? ` ve ${res.scrubbedKeys.length} değer .env dosyasından temizlendi`
            : '';
        showToast(
          res.importedKeys.length > 0
            ? `${res.importedKeys.length} kimlik bilgisi kasaya taşındı${scrubNote}.`
            : res.scrubbedKeys.length > 0
              ? `Kasadaki mevcut değerler korundu ve ${res.scrubbedKeys.length} düz metin değer .env dosyasından temizlendi.`
              : '.env içinde taşınacak kimlik bilgisi bulunamadı.',
          res.importedKeys.length > 0 || res.scrubbedKeys.length > 0 ? 'success' : 'info',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(msg, 'error');
        throw err;
      }
    },
    [refreshMcp, refreshModels, showToast],
  );
  const handleDragConversationStart = useCallback((id: string) => setDraggingConvId(id), []);
  const handleDragConversationEnd = useCallback(() => {
    setDraggingConvId(null);
    setDragHoverPaneIndex(null);
  }, []);
  const handleResetSinglePane = useCallback(
    () => setSplitLayout((prev) => maximizeSplitPane(prev, prev.focusedIndex)),
    [],
  );

  const activeNotesCount = useMemo(
    () => notes.filter((n) => n.enabled).length,
    [notes],
  );
  const activeMessages = activeConvId ? (chatState.messagesByConv[activeConvId] ?? []) : [];
  const activeRun = activeConvId ? chatState.streamsByConv[activeConvId] : undefined;
  const activeError =
    (activeConvId ? chatState.errorsByConv[activeConvId] : null) ?? globalError;

  const paneCount = splitLayout.paneIds.length;
  const isSplitMode = paneCount > 1;
  const gridClass =
    paneCount === 1
      ? 'grid-cols-1 grid-rows-1'
      : paneCount === 2
        ? 'grid-cols-2 grid-rows-1'
        : 'grid-cols-2 grid-rows-2';

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-cx-bg text-cx-text">
      {!sidebarCollapsed && (
        <div
          onClick={toggleSidebar}
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-black/55 md:hidden"
        />
      )}
      <Sidebar
        collapsed={sidebarCollapsed}
        onCloseMobile={toggleSidebar}
        conversations={conversations}
        activeConversationId={activeConvId}
        openPaneIds={splitLayout.paneIds}
        runningConversationIds={runningConversationIds}
        approvalPendingConversationIds={approvalPendingConversationIds}
        activeNotesCount={activeNotesCount}
        templatesCount={templates.length}
        credentialsStoredCount={credentialsOverview?.storedCount ?? 0}
        credentialsEnvPlaintextCount={credentialsOverview?.envPlaintextCount ?? 0}
        servers={servers}
        onSelectConversation={handleSelectConversation}
        onOpenInSplit={handleOpenInSplit}
        onDragConversationStart={handleDragConversationStart}
        onDragConversationEnd={handleDragConversationEnd}
        onNewConversation={handleNewConversation}
        onDeleteConversation={handleDeleteConversation}
        onOpenTemplatesModal={handleOpenTemplatesModal}
        onOpenNotesModal={handleOpenNotesModal}
        onOpenCredentialsModal={handleOpenCredentialsFromSidebar}
        onOpenMcpModal={handleOpenMcpModal}
      />

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-cx-bg">
        <HeaderBar
          modelOptions={modelOptions}
          activeModel={settings.activeModel}
          agentMode={settings.agentMode ?? 'single'}
          subagentModel={settings.subagentModel ?? ''}
          litellmConfigured={litellmConfigured}
          copilotAvailable={copilotAvailable}
          approvalMode={settings.approvalMode}
          viewMode={viewMode}
          activeToolCallsCount={activeToolCallsCount}
          runningRunsCount={runningConversationIds.size}
          sidebarCollapsed={sidebarCollapsed}
          splitPaneCount={paneCount}
          onToggleSidebar={toggleSidebar}
          onChangeViewMode={setViewMode}
          onResetSinglePane={handleResetSinglePane}
          onChangeModel={handleChangeModel}
          onChangeAgentMode={handleChangeAgentMode}
          onChangeSubagentModel={handleChangeSubagentModel}
          onChangeApprovalMode={handleChangeApprovalMode}
        />

        {viewMode === 'map' ? (
          <AgentWorkflowMap
            conversations={conversations}
            activeConversationId={activeConvId}
            messages={activeMessages}
            streamingMessage={activeRun?.streamingMessage ?? null}
            pendingApproval={activeRun?.pendingApproval ?? null}
            isBusy={Boolean(activeRun)}
            errorBanner={activeError}
            runningConversationIds={runningConversationIds}
            approvalPendingConversationIds={approvalPendingConversationIds}
            servers={servers}
            activeProvider={activeProvider}
            activeModel={settings.activeModel}
            agentMode={settings.agentMode ?? 'single'}
            subagentModel={settings.subagentModel ?? ''}
            approvalMode={settings.approvalMode}
            activeNotesCount={activeNotesCount}
            onSelectConversation={(id) => {
              void handleSelectConversation(id);
            }}
            onBackToChat={() => setViewMode('chat')}
            onSendMessage={(text) => {
              void handleSendMessage(activeConvId, splitLayout.focusedIndex, text);
            }}
            onStopRun={() => {
              void handleStopRun(activeConvId);
            }}
            onApprovalDecision={(approvalId, decision, reason, switchToAuto) =>
              handleApprovalDecision(
                activeConvId,
                approvalId,
                decision,
                reason,
                switchToAuto,
              )
            }
            onOpenNotesModal={() => setNotesModalOpen(true)}
            onOpenMcpModal={() => setMcpModalOpen(true)}
            onChangeApprovalMode={(mode) => {
              void handleChangeApprovalMode(mode);
            }}
            onToggleMcpTool={handleToggleMcpTool}
          />
        ) : (
          <div
            className={`grid min-h-0 flex-1 ${gridClass} ${isSplitMode ? 'gap-2 bg-cx-divider/70 p-2' : ''}`}
          >
            {splitLayout.paneIds.map((paneConvId, paneIdx) => {
              const paneMessages = paneConvId
                ? (chatState.messagesByConv[paneConvId] ?? [])
                : [];
              const paneRun = paneConvId ? chatState.streamsByConv[paneConvId] : undefined;
              const paneError =
                (paneConvId ? chatState.errorsByConv[paneConvId] : null) ??
                (paneIdx === splitLayout.focusedIndex ? globalError : null);
              const isFocused = paneIdx === splitLayout.focusedIndex;
              const isHoveredDrop = draggingConvId !== null && dragHoverPaneIndex === paneIdx;
              const paneTitle = paneConvId
                ? (conversationTitles.get(paneConvId) ?? 'Sohbet')
                : 'Yeni Sohbet';
              const spanClass = paneCount === 3 && paneIdx === 2 ? 'col-span-2' : '';

              const dropHint =
                draggingConvId !== null
                  ? paneConvId === draggingConvId
                    ? 'Bu sohbet zaten bu panelde açık'
                    : splitLayout.paneIds.includes(draggingConvId)
                      ? 'Bu panelle yer değiştir'
                      : paneCount < MAX_SPLIT_PANES
                        ? `Bölünmüş panel olarak ekle (${paneCount + 1}/${MAX_SPLIT_PANES})`
                        : `Bu panelde değiştir (maks. ${MAX_SPLIT_PANES} panel)`
                  : '';

              return (
                <section
                  key={paneConvId ? `pane-${paneConvId}` : `pane-empty-${paneIdx}`}
                  onMouseDown={() => {
                    if (!isFocused) {
                      setSplitLayout((prev) => ({ ...prev, focusedIndex: paneIdx }));
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (dragHoverPaneIndex !== paneIdx) {
                      setDragHoverPaneIndex(paneIdx);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragHoverPaneIndex((cur) => (cur === paneIdx ? null : cur));
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId =
                      e.dataTransfer.getData(CONV_DRAG_MIME) ||
                      e.dataTransfer.getData('text/plain') ||
                      draggingConvId;
                    setDraggingConvId(null);
                    setDragHoverPaneIndex(null);
                    if (droppedId) {
                      void handleOpenInSplit(droppedId, paneIdx);
                    }
                  }}
                  className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-cx-bg ${spanClass} ${
                    isSplitMode
                      ? `rounded-xl border transition-colors duration-150 ${
                          isFocused
                            ? 'border-cx-accent/55'
                            : 'border-cx-border'
                        }`
                      : ''
                  }`}
                >
                  {isSplitMode && (
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-cx-divider bg-cx-header px-3 py-1.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-semibold ${
                            isFocused
                              ? 'bg-cx-accent/20 text-cx-accent'
                              : 'bg-cx-surface text-cx-text-muted'
                          }`}
                        >
                          {paneIdx + 1}
                        </span>
                        <span className="truncate text-[13px] font-medium text-cx-text">
                          {paneTitle}
                        </span>
                        {paneRun?.pendingApproval ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            <ShieldAlert className="h-2.5 w-2.5" />
                            Onay
                          </span>
                        ) : paneRun ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          title="Tek ekrana büyüt"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSplitLayout((prev) => maximizeSplitPane(prev, paneIdx));
                          }}
                          className="rounded p-1 text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Paneli kapat"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSplitLayout((prev) => closeSplitPane(prev, paneIdx));
                          }}
                          className="rounded p-1 text-cx-text-muted transition-colors duration-150 hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  <ChatView
                    conversationId={paneConvId}
                    messages={paneMessages}
                    streamingMessage={paneRun?.streamingMessage ?? null}
                    pendingApproval={paneRun?.pendingApproval ?? null}
                    isBusy={Boolean(paneRun)}
                    errorBanner={paneError}
                    compact={isSplitMode}
                    templates={templates}
                    servers={servers}
                    onOpenTemplatesModal={() => setTemplatesModalOpen(true)}
                    onOpenMap={() => {
                      setSplitLayout((prev) => ({ ...prev, focusedIndex: paneIdx }));
                      setViewMode('map');
                    }}
                    onDismissError={() => {
                      if (paneConvId) {
                        setChatState((prev) => clearConversationError(prev, paneConvId));
                      }
                      if (paneIdx === splitLayout.focusedIndex) {
                        setGlobalError(null);
                      }
                    }}
                    onSendMessage={(text) => {
                      void handleSendMessage(paneConvId, paneIdx, text);
                    }}
                    onEditMessage={(messageId, messageIndex, newText) => {
                      void handleSendMessage(paneConvId, paneIdx, newText, {
                        messageId,
                        messageIndex,
                      });
                    }}
                    onStopRun={() => {
                      void handleStopRun(paneConvId);
                    }}
                    onApprovalDecision={(approvalId, decision, reason, switchToAuto) =>
                      handleApprovalDecision(
                        paneConvId,
                        approvalId,
                        decision,
                        reason,
                        switchToAuto,
                      )
                    }
                  />

                  {draggingConvId !== null && (
                    <div
                      className={`pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed transition-colors duration-150 ${
                        isHoveredDrop
                          ? 'border-cx-accent bg-cx-active/70'
                          : 'border-cx-border bg-cx-bg/65'
                      }`}
                    >
                      <div
                        className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-medium shadow-md shadow-black/25 ${
                          isHoveredDrop
                            ? 'bg-[#0891B2] text-cx-text'
                            : 'border border-cx-border bg-cx-surface text-cx-text'
                        }`}
                      >
                        <Columns2 className="h-4 w-4" />
                        <span>{dropHint}</span>
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </main>

      {/* Lightweight Toast Notification */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          className={`animate-toast-in fixed bottom-5 right-5 z-[60] flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium shadow-md shadow-black/25 ${
            toast.tone === 'success'
              ? 'border-emerald-500/35 bg-cx-surface text-emerald-300'
              : toast.tone === 'error'
                ? 'border-rose-500/40 bg-cx-surface text-rose-300'
                : 'border-cx-border bg-cx-surface text-cx-text'
          }`}
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-cx-success" />
          ) : toast.tone === 'error' ? (
            <ShieldAlert className="h-4 w-4 text-cx-error" />
          ) : (
            <Info className="h-4 w-4 text-cx-accent" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      <TemplatesModal
        open={templatesModalOpen}
        templates={templates}
        onClose={() => setTemplatesModalOpen(false)}
        onCreateTemplate={async (input) => {
          await createTemplate(input);
          setTemplates(await getTemplates());
          showToast('Şablon eklendi.', 'success');
        }}
        onUpdateTemplate={async (id, patch) => {
          await updateTemplate(id, patch);
          setTemplates(await getTemplates());
          showToast('Şablon güncellendi.', 'success');
        }}
        onDeleteTemplate={async (id) => {
          await deleteTemplate(id);
          setTemplates(await getTemplates());
          showToast('Şablon silindi.', 'info');
        }}
        onRunTemplate={(prompt) => {
          void handleSendMessage(activeConvId, splitLayout.focusedIndex, prompt);
        }}
      />

      <NotesPromptModal
        open={notesModalOpen}
        settings={settings}
        notes={notes}
        onClose={() => setNotesModalOpen(false)}
        onSaveSystemPrompt={async (systemPrompt) => {
          const updated = await updateSettings({ systemPrompt });
          setSettings(updated);
          showToast('System prompt kaydedildi.', 'success');
        }}
        onResetSystemPrompt={async () => {
          const updated = await updateSettings({ resetSystemPrompt: true });
          setSettings(updated);
          showToast('System prompt varsayılana sıfırlandı.', 'info');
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
          showToast('Not eklendi.', 'success');
        }}
        onUpdateNote={async (id, patch) => {
          await updateNote(id, patch);
          setNotes(await getNotes());
        }}
        onDeleteNote={async (id) => {
          await deleteNote(id);
          setNotes(await getNotes());
          showToast('Not silindi.', 'info');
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
          showToast(`${serverId} yeniden bağlandı.`, 'success');
        }}
        onToggleServer={async (serverId, enabled) => {
          await toggleMcpServer(serverId, enabled);
          await refreshMcp();
        }}
        onToggleAllServers={async (enabled) => {
          setServers(await toggleAllMcpServers(enabled));
          showToast(
            enabled ? 'Tüm MCP sunucuları açıldı.' : 'Tüm MCP sunucuları kapatıldı.',
            'info',
          );
        }}
        onToggleTool={handleToggleMcpTool}
        onToggleAllServerTools={handleToggleAllServerTools}
        onToggleCopilotAccess={async (serverId, allowed) => {
          await setMcpCopilotAccess(serverId, allowed);
          await refreshMcp();
        }}
        onOpenCredentialsModal={(initialSearch) => {
          setMcpModalOpen(false);
          handleOpenCredentialsModal(initialSearch ?? '');
        }}
      />

      <CredentialsModal
        open={credentialsModalOpen}
        overview={credentialsOverview}
        initialQuery={credentialsInitialQuery}
        onClose={() => setCredentialsModalOpen(false)}
        onSaveCredentials={handleSaveCredentials}
        onDeleteCredential={handleDeleteCredential}
        onImportFromEnv={handleImportCredentialsFromEnv}
      />
    </div>
  );
}
