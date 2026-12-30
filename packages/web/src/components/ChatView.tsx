import type {
  ChatMessage,
  McpServerInfo,
  PromptTemplate,
  ToolCallTrace,
} from '@by-assistant/shared';
import {
  ArrowDown,
  BookmarkCheck,
  Loader2,
  Network,
  PenLine,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { summarizeToolCall } from '../workflowMap.js';
import { MessageBubble } from './MessageBubble.js';

const MESSAGE_PAGE_SIZE = 40;

interface ChatViewProps {
  conversationId: string | null;
  messages: ChatMessage[];
  streamingMessage: ChatMessage | null;
  pendingApproval: { approvalId: string; toolCall: ToolCallTrace } | null;
  isBusy: boolean;
  errorBanner: string | null;
  compact?: boolean;
  templates?: PromptTemplate[];
  servers?: McpServerInfo[];
  onOpenTemplatesModal?: () => void;
  onOpenMap?: () => void;
  onDismissError?: () => void;
  onSendMessage: (text: string) => void;
  onStopRun: () => void;
  onApprovalDecision: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
}

const STARTER_PROMPTS = [
  {
    title: 'Takım Jira Ticketlarını Özetle',
    prompt:
      'API Gateway takım filtresindeki açık Jira ticketlarını getir, öncelik ve duruma göre özetle.',
  },
  {
    title: 'Bana Atanmış İşler',
    prompt: 'Jira üzerinde bana atanmış açık kartları listele ve kısaca özetle.',
  },
  {
    title: 'OpenSearch 5xx Analizi',
    prompt:
      'OpenSearch üzerinde son 1 saatteki API Gateway 5xx hatalarını index mappingine bakarak analiz et.',
  },
  {
    title: 'InfluxDB Metriklerini Keşfet',
    prompt: 'InfluxDB v1 üzerindeki mevcut measurementları ve temel şemayı listele.',
  },
];

export function ChatView({
  conversationId,
  messages,
  streamingMessage,
  pendingApproval,
  isBusy,
  errorBanner,
  compact = false,
  templates = [],
  servers = [],
  onOpenTemplatesModal,
  onOpenMap,
  onDismissError,
  onSendMessage,
  onStopRun,
  onApprovalDecision,
}: ChatViewProps) {
  const [draftsByConv, setDraftsByConv] = useState<Record<string, string>>({});
  const [visibleCountByConv, setVisibleCountByConv] = useState<Record<string, number>>({});
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [templateSearch, setTemplateSearch] = useState('');
  const [showScrollDown, setShowScrollDown] = useState(false);
  const templateMenuRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const prevConvIdRef = useRef<string | null>(conversationId);
  const needsInstantScrollRef = useRef(true);
  const isNearBottomRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const pendingScrollAdjustRef = useRef<number | null>(null);
  const latestRef = useRef({ isBusy, onSendMessage });
  latestRef.current = { isBusy, onSendMessage };
  const draftKey = conversationId ?? '__new__';
  const input = draftsByConv[draftKey] ?? '';

  const visibleCount = visibleCountByConv[draftKey] ?? MESSAGE_PAGE_SIZE;
  const hiddenCount = Math.max(0, messages.length - visibleCount);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [messages, hiddenCount],
  );

  const setInput = useCallback(
    (next: string) => {
      setDraftsByConv((prev) => ({ ...prev, [draftKey]: next }));
    },
    [draftKey],
  );

  // Slash-command template trigger when input starts with "/"
  const slashQuery =
    input.startsWith('/') && !input.includes('\n') && input.length <= 40
      ? input.slice(1).trim().toLowerCase()
      : null;
  const menuVisible = templateMenuOpen || slashQuery !== null;
  const effectiveSearch = (slashQuery !== null ? slashQuery : templateSearch).trim().toLowerCase();

  // Auto-resize composer textarea cleanly up to 176px
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(176, Math.max(36, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [input, compact, conversationId]);

  useEffect(() => {
    if (!menuVisible) return;
    const onMouseDown = (e: MouseEvent) => {
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTemplateMenuOpen(false);
        if (slashQuery !== null) {
          setInput('');
        }
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuVisible, slashQuery, setInput]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const filteredTemplates = useMemo(
    () =>
      templates.filter((tpl) => {
        if (!effectiveSearch) return true;
        return (
          tpl.title.toLowerCase().includes(effectiveSearch) ||
          tpl.prompt.toLowerCase().includes(effectiveSearch) ||
          (tpl.category ?? '').toLowerCase().includes(effectiveSearch)
        );
      }),
    [templates, effectiveSearch],
  );

  const starterCards =
    templates.length > 0
      ? templates.slice(0, 6).map((t) => ({
          id: t.id,
          title: t.title,
          category: t.category,
          prompt: t.prompt,
        }))
      : STARTER_PROMPTS.map((s) => ({
          id: s.title,
          title: s.title,
          category: undefined,
          prompt: s.prompt,
        }));

  const readyServersCount = servers.filter(
    (s) => s.availableForActiveProvider && s.status === 'connected',
  ).length;
  const availableServersCount = servers.filter((s) => s.availableForActiveProvider).length;

  const activeRunningTool =
    streamingMessage?.toolCalls?.find((tc) => tc.status === 'running') ?? null;

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
    setShowScrollDown(distanceFromBottom > 160);
  };

  const scrollToBottom = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  // Preserve viewport anchor when expanding older messages above the current scroll position
  useLayoutEffect(() => {
    const prevHeight = pendingScrollAdjustRef.current;
    if (prevHeight === null) return;
    pendingScrollAdjustRef.current = null;
    const el = scrollContainerRef.current;
    if (!el) return;
    const delta = el.scrollHeight - prevHeight;
    if (delta > 0) {
      el.scrollTop += delta;
    }
  }, [visibleCount]);

  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    if (prevConvIdRef.current !== conversationId) {
      prevConvIdRef.current = conversationId;
      needsInstantScrollRef.current = true;
      isNearBottomRef.current = true;
      setShowScrollDown(false);
    }

    if (needsInstantScrollRef.current) {
      el.scrollTop = el.scrollHeight;
      if (messages.length > 0 || streamingMessage) {
        needsInstantScrollRef.current = false;
      }
      return;
    }

    if (isNearBottomRef.current && scrollRafRef.current === null) {
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const container = scrollContainerRef.current;
        if (container && isNearBottomRef.current) {
          container.scrollTop = container.scrollHeight;
        }
      });
    }
  }, [conversationId, messages, streamingMessage, pendingApproval]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    isNearBottomRef.current = true;
    setTemplateMenuOpen(false);
    setTemplateSearch('');
    setDraftsByConv((prev) => ({ ...prev, [draftKey]: '' }));
    onSendMessage(trimmed);
  };

  const handleReusePrompt = useCallback(
    (text: string) => {
      setDraftsByConv((prev) => ({ ...prev, [draftKey]: text }));
      window.setTimeout(() => textareaRef.current?.focus(), 0);
    },
    [draftKey],
  );

  const handleSelectAskOption = useCallback((ans: string) => {
    if (!latestRef.current.isBusy) {
      latestRef.current.onSendMessage(ans);
    }
  }, []);

  const handleRegenerate = useCallback((prompt: string) => {
    if (!latestRef.current.isBusy) {
      latestRef.current.onSendMessage(prompt);
    }
  }, []);

  const handleShowMoreMessages = (showAll = false) => {
    const el = scrollContainerRef.current;
    if (el) {
      pendingScrollAdjustRef.current = el.scrollHeight;
    }
    setVisibleCountByConv((prev) => {
      const current = prev[draftKey] ?? MESSAGE_PAGE_SIZE;
      return {
        ...prev,
        [draftKey]: showAll ? messages.length : Math.min(messages.length, current + MESSAGE_PAGE_SIZE),
      };
    });
  };

  const isEmpty = messages.length === 0 && !streamingMessage;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto ${compact ? 'px-3 py-4' : 'px-4 py-6 sm:px-8'}`}
      >
        <div className={`mx-auto space-y-5 ${compact ? 'max-w-none' : 'max-w-4xl space-y-6'}`}>
          {isEmpty ? (
            <div className={compact ? 'py-6' : 'py-12'}>
              <div className={compact ? 'mb-5 text-center' : 'mb-8 text-center'}>
                <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/15 text-cyan-300 ring-1 ring-cyan-500/30 shadow-lg shadow-cyan-950/30">
                  <Sparkles className="h-5 w-5" />
                </div>
                <h2 className={`${compact ? 'text-base' : 'text-xl'} font-semibold tracking-tight text-slate-100`}>
                  On-Premise API Gateway Asistanına Hoş Geldin
                </h2>
                <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-slate-400 sm:text-sm">
                  Jira, Confluence, GitLab, Concourse CI/CD, lokal dosyalar, OpenSearch ve
                  InfluxDB v1 üzerinde MCP araçlarıyla analiz yapabilir; kod klonlayıp
                  düzenleyebilirim.
                </p>

                {!compact && (servers.length > 0 || onOpenMap) && (
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {servers.length > 0 && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-1 text-[11px] font-medium text-slate-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {readyServersCount}/{availableServersCount} MCP sunucusu hazır
                      </span>
                    )}
                    {onOpenMap && (
                      <button
                        type="button"
                        onClick={onOpenMap}
                        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                      >
                        <Network className="h-3.5 w-3.5" />
                        Canlı Haritayı Aç
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'gap-3 sm:grid-cols-2'}`}>
                {starterCards.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSendMessage(item.prompt)}
                    className={`group rounded-xl border border-slate-800/90 bg-slate-900/65 text-left transition hover:-translate-y-0.5 hover:border-cyan-500/45 hover:bg-slate-900 hover:shadow-lg hover:shadow-black/30 ${compact ? 'p-3' : 'p-4'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-100 transition group-hover:text-cyan-200">
                        {item.title}
                      </span>
                      {item.category && (
                        <span className="shrink-0 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                          {item.category}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-400">
                      {item.prompt}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {hiddenCount > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-800/80 bg-slate-900/55 px-3 py-2 text-xs text-slate-300">
                  <button
                    type="button"
                    onClick={() => handleShowMoreMessages(false)}
                    className="rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                  >
                    Önceki {hiddenCount} mesajdan +{Math.min(MESSAGE_PAGE_SIZE, hiddenCount)} göster
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShowMoreMessages(true)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
                  >
                    Tümünü göster
                  </button>
                </div>
              )}

              {visibleMessages.map((msg, idx) => {
                const absIdx = hiddenCount + idx;
                const prevUser =
                  msg.role === 'assistant' && absIdx > 0 && messages[absIdx - 1]?.role === 'user'
                    ? messages[absIdx - 1]
                    : null;
                const isLastAssistant = msg.role === 'assistant' && absIdx === messages.length - 1;

                return (
                  <MessageBubble
                    key={msg.id}
                    message={msg}
                    canRegenerate={Boolean(!isBusy && isLastAssistant && prevUser)}
                    regeneratePrompt={prevUser?.content}
                    onRegenerate={handleRegenerate}
                    onReusePrompt={handleReusePrompt}
                    onOpenMap={onOpenMap}
                    onSelectAskOption={handleSelectAskOption}
                  />
                );
              })}

              {streamingMessage && (
                <MessageBubble
                  message={streamingMessage}
                  isStreaming
                  pendingApproval={pendingApproval}
                  onApprovalDecision={onApprovalDecision}
                  onOpenMap={onOpenMap}
                  onSelectAskOption={handleSelectAskOption}
                />
              )}
            </>
          )}

          {errorBanner && (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-3 text-xs text-rose-300">
              <span className="leading-relaxed">{errorBanner}</span>
              {onDismissError && (
                <button
                  type="button"
                  aria-label="Hata mesajını kapat"
                  onClick={onDismissError}
                  className="shrink-0 rounded p-0.5 text-rose-400 transition hover:bg-rose-500/20 hover:text-rose-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button */}
      {showScrollDown && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="En alta in"
          className="animate-toast-in absolute bottom-24 right-6 z-20 inline-flex items-center gap-1.5 rounded-full border border-slate-700/90 bg-slate-900/95 px-3 py-1.5 text-xs font-medium text-slate-200 shadow-xl backdrop-blur-md transition hover:border-cyan-500/50 hover:text-white"
        >
          {isBusy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />}
          <ArrowDown className="h-3.5 w-3.5" />
          <span>En alta in</span>
        </button>
      )}

      <div
        className={`border-t border-slate-800/80 bg-slate-950/95 backdrop-blur-md ${compact ? 'px-3 py-2.5' : 'px-4 py-3 sm:px-8'}`}
      >
        <div
          ref={templateMenuRef}
          className={`relative mx-auto ${compact ? 'max-w-none' : 'max-w-4xl'}`}
        >
          {/* Live Active Tool Strip */}
          {isBusy && activeRunningTool && onOpenMap && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-emerald-200">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                <span className="truncate font-medium">
                  {activeRunningTool.serverLabel} · {summarizeToolCall(activeRunningTool)}
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenMap}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <Network className="h-3 w-3" />
                Haritada İzle
              </button>
            </div>
          )}

          {menuVisible && (
            <div className="animate-toast-in absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl">
              <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                {slashQuery !== null ? (
                  <span className="flex-1 text-xs text-slate-300">
                    <code className="rounded bg-slate-800 px-1 py-0.5 text-cyan-300">/{slashQuery}</code>{' '}
                    şablonları filtreleniyor
                  </span>
                ) : (
                  <input
                    type="text"
                    autoFocus
                    value={templateSearch}
                    onChange={(e) => setTemplateSearch(e.target.value)}
                    placeholder="Şablon ara..."
                    className="flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
                  />
                )}
                {onOpenTemplatesModal && (
                  <button
                    type="button"
                    onClick={() => {
                      setTemplateMenuOpen(false);
                      onOpenTemplatesModal();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-medium text-cyan-300 transition hover:bg-slate-700"
                  >
                    <Plus className="h-3 w-3" />
                    Yönet
                  </button>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto p-1.5">
                {filteredTemplates.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-slate-500">
                    {templates.length === 0
                      ? 'Henüz kayıtlı şablon yok.'
                      : 'Aramayla eşleşen şablon bulunamadı.'}
                  </div>
                ) : (
                  <ul className="space-y-1">
                    {filteredTemplates.map((tpl) => (
                      <li key={tpl.id} className="group relative">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setTemplateMenuOpen(false);
                            setTemplateSearch('');
                            if (slashQuery !== null) setInput('');
                            isNearBottomRef.current = true;
                            onSendMessage(tpl.prompt);
                          }}
                          className="w-full rounded-lg px-3 py-2 pr-9 text-left transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {tpl.title}
                            </span>
                            {tpl.category && (
                              <span className="shrink-0 rounded-full bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                                {tpl.category}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                            {tpl.prompt}
                          </div>
                        </button>
                        <button
                          type="button"
                          title="Göndermeden metin kutusuna yapıştır"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInput(tpl.prompt);
                            setTemplateMenuOpen(false);
                            setTemplateSearch('');
                            window.setTimeout(() => textareaRef.current?.focus(), 0);
                          }}
                          className="absolute right-1.5 top-2 rounded p-1 text-slate-500 opacity-0 transition hover:bg-slate-700 hover:text-slate-100 group-hover:opacity-100"
                        >
                          <PenLine className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          <div className="flex items-end gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2 shadow-lg shadow-black/20 transition focus-within:border-cyan-500/60 focus-within:ring-1 focus-within:ring-cyan-500/20">
            <button
              type="button"
              title="Hazır şablon seç veya / yazarak filtrele"
              onClick={() => setTemplateMenuOpen((open) => !open)}
              className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                menuVisible
                  ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:text-white'
              }`}
            >
              <BookmarkCheck className="h-3.5 w-3.5 text-cyan-400" />
              {!compact && <span>Şablonlar</span>}
            </button>
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={
                compact
                  ? 'Mesaj yazın (/ şablon)...'
                  : 'Görev verin veya / ile şablon seçin...'
              }
              className="max-h-44 flex-1 resize-none overflow-y-auto bg-transparent px-2 py-2 text-sm leading-5 text-slate-100 placeholder-slate-500 outline-none"
            />
            {isBusy ? (
              <button
                type="button"
                onClick={onStopRun}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white transition hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                {!compact && 'Durdur'}
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={submit}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-cyan-600 px-3 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                {!compact && 'Gönder'}
              </button>
            )}
          </div>
          {!compact && (
            <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
              <span>Enter gönder · Shift+Enter yeni satır · / şablon · Alt+M harita</span>
              <span>Araç akışı canlı olarak haritaya yansır</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
