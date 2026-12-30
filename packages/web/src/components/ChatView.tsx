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
  Square,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { summarizeToolCall } from '../workflowMap.js';
import { CortexLogo } from './CortexLogo.js';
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
  onEditMessage?: (messageId: string, messageIndex: number, newText: string) => void;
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
  onEditMessage,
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
  const latestRef = useRef({ isBusy, onSendMessage, onEditMessage });
  latestRef.current = { isBusy, onSendMessage, onEditMessage };
  const draftKey = conversationId ?? '__new__';
  const input = draftsByConv[draftKey] ?? '';

  const visibleCount = visibleCountByConv[draftKey] ?? MESSAGE_PAGE_SIZE;
  const hiddenCount = Math.max(0, messages.length - visibleCount);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [messages, hiddenCount],
  );

  const isEmpty = messages.length === 0 && !streamingMessage;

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

  // Auto-resize composer textarea cleanly up to 184px
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const minHeight = isEmpty && !compact ? 56 : 32;
    const nextHeight = Math.min(184, Math.max(minHeight, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [input, compact, conversationId, isEmpty]);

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

  const handleEditMessage = useCallback(
    (messageId: string, messageIndex: number, newText: string) => {
      if (!latestRef.current.isBusy && latestRef.current.onEditMessage) {
        isNearBottomRef.current = true;
        latestRef.current.onEditMessage(messageId, messageIndex, newText);
      }
    },
    [],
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
        [draftKey]: showAll
          ? messages.length
          : Math.min(messages.length, current + MESSAGE_PAGE_SIZE),
      };
    });
  };

  const errorBannerNode = errorBanner ? (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-950/25 px-4 py-3 text-[13px] text-rose-300">
      <span className="leading-relaxed">{errorBanner}</span>
      {onDismissError && (
        <button
          type="button"
          aria-label="Hata mesajını kapat"
          onClick={onDismissError}
          className="shrink-0 rounded p-0.5 text-rose-400 transition-colors duration-150 hover:bg-rose-500/20 hover:text-rose-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  ) : null;

  return (
    <div
      className={`@container relative flex min-h-0 min-w-0 flex-1 flex-col bg-cx-bg ${
        isEmpty ? 'overflow-y-auto' : 'overflow-hidden'
      }`}
    >
      {/* Child 1: Welcome Hero (empty) OR Scrollable Message List (active) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={
          isEmpty
            ? `flex shrink-0 flex-col items-center ${compact ? 'px-4 pt-6 pb-4' : 'mt-auto px-4 pt-8 pb-6 @md:px-8'}`
            : `min-h-0 flex-1 overflow-y-auto ${compact ? 'px-3 py-4' : 'px-4 py-6 @md:px-8'}`
        }
      >
        {isEmpty ? (
          <div className={`mx-auto w-full text-center ${compact ? 'max-w-none' : 'max-w-[880px]'}`}>
            <div
              className={`mx-auto mb-4 flex items-center justify-center rounded-2xl border border-cx-border bg-cx-surface text-cx-accent ${
                compact ? 'h-12 w-12' : 'h-[52px] w-[52px]'
              }`}
            >
              <CortexLogo className={compact ? 'h-6 w-6' : 'h-7 w-7'} />
            </div>
            <h2
              className={`font-semibold leading-tight tracking-[-0.02em] text-cx-text ${
                compact ? 'text-xl' : 'text-[26px] @sm:text-[32px]'
              }`}
            >
              Bugün ne üzerinde çalışıyoruz?
            </h2>
            <p
              className={`mx-auto mt-2.5 max-w-[600px] leading-[1.6] text-cx-text-secondary ${
                compact ? 'text-[13px]' : 'text-[15px]'
              }`}
            >
              Bağlı servisler üzerinden görevlerinizi yönetebilir, sistemleri analiz edebilir ve
              kod üzerinde çalışabilirim.
            </p>

            {!compact && (servers.length > 0 || onOpenMap) && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {servers.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-cx-divider bg-cx-surface px-3 py-1 text-[12px] font-medium text-cx-text-secondary">
                    <span className="h-1.5 w-1.5 rounded-full bg-cx-success" />
                    {readyServersCount}/{availableServersCount} MCP sunucusu hazır
                  </span>
                )}
                {onOpenMap && (
                  <button
                    type="button"
                    onClick={onOpenMap}
                    className="inline-flex items-center gap-1.5 rounded-full border border-cx-border bg-cx-surface px-3 py-1 text-[12px] font-medium text-cx-text-secondary transition-colors duration-150 hover:border-cx-success/40 hover:text-cx-success"
                  >
                    <Network className="h-3.5 w-3.5 text-cx-success" />
                    Canlı Haritayı Aç
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className={`mx-auto ${compact ? 'max-w-none space-y-5' : 'max-w-[860px] space-y-7'}`}>
            {hiddenCount > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-cx-divider bg-cx-surface/70 px-3 py-2 text-[12px] text-cx-text-secondary">
                <button
                  type="button"
                  onClick={() => handleShowMoreMessages(false)}
                  className="rounded-lg border border-cx-accent/35 bg-cx-accent/10 px-2.5 py-1 font-medium text-cx-accent transition-colors duration-150 hover:bg-cx-accent/15"
                >
                  Önceki {hiddenCount} mesajdan +{Math.min(MESSAGE_PAGE_SIZE, hiddenCount)} göster
                </button>
                <button
                  type="button"
                  onClick={() => handleShowMoreMessages(true)}
                  className="rounded-lg border border-cx-border px-2.5 py-1 font-medium text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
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
                  messageIndex={absIdx}
                  canEdit={!isBusy && Boolean(onEditMessage)}
                  canRegenerate={Boolean(!isBusy && isLastAssistant && prevUser)}
                  regeneratePrompt={prevUser?.content}
                  onRegenerate={handleRegenerate}
                  onEditMessage={handleEditMessage}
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

            {errorBannerNode}
          </div>
        )}
      </div>

      {/* Floating Scroll-to-Bottom Button */}
      {!isEmpty && showScrollDown && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="En alta in"
          className="animate-toast-in absolute bottom-28 right-6 z-20 inline-flex items-center gap-1.5 rounded-full border border-cx-border bg-cx-surface px-3 py-1.5 text-[12px] font-medium text-cx-text shadow-md shadow-black/25 transition-colors duration-150 hover:bg-cx-hover"
        >
          {isBusy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cx-accent" />}
          <ArrowDown className="h-3.5 w-3.5" />
          <span>En alta in</span>
        </button>
      )}

      {/* Child 2: Always-mounted Composer (same position in tree prevents unmount/remount) */}
      <div
        key="chat-composer"
        className={
          isEmpty
            ? `shrink-0 ${compact ? 'px-4 pb-4' : 'px-4 pb-5 @md:px-8'}`
            : `shrink-0 border-t border-cx-divider bg-cx-bg pb-[max(0.75rem,env(safe-area-inset-bottom))] ${
                compact ? 'px-3 pt-2.5' : 'px-4 pt-3 @md:px-8'
              }`
        }
      >
        <div
          ref={templateMenuRef}
          className={`relative mx-auto ${compact ? 'max-w-none' : 'max-w-[880px]'}`}
        >
          {/* Live Active Tool Strip */}
          {isBusy && activeRunningTool && onOpenMap && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-cx-success/30 bg-cx-surface px-3 py-1.5 text-[12px]">
              <div className="flex min-w-0 items-center gap-2 text-cx-success">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span className="truncate font-medium">
                  {activeRunningTool.serverLabel} · {summarizeToolCall(activeRunningTool)}
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenMap}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-cx-success/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-cx-success transition-colors duration-150 hover:bg-emerald-500/20"
              >
                <Network className="h-3 w-3" />
                Haritada İzle
              </button>
            </div>
          )}

          {menuVisible && (
            <div className="animate-toast-in absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-cx-border bg-cx-surface shadow-lg shadow-black/35">
              <div className="flex items-center gap-2 border-b border-cx-divider px-3 py-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-cx-text-muted" />
                {slashQuery !== null ? (
                  <span className="flex-1 text-[12px] text-cx-text-secondary">
                    <code className="rounded bg-cx-bg px-1 py-0.5 text-cx-accent">
                      /{slashQuery}
                    </code>{' '}
                    şablonları filtreleniyor
                  </span>
                ) : (
                  <input
                    type="text"
                    autoFocus
                    value={templateSearch}
                    onChange={(e) => setTemplateSearch(e.target.value)}
                    placeholder="Şablon ara..."
                    className="flex-1 bg-transparent text-[13px] text-cx-text placeholder-cx-text-muted outline-none"
                  />
                )}
                {onOpenTemplatesModal && (
                  <button
                    type="button"
                    onClick={() => {
                      setTemplateMenuOpen(false);
                      onOpenTemplatesModal();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-cx-hover px-2 py-1 text-[11px] font-medium text-cx-accent transition-colors duration-150 hover:bg-cx-active"
                  >
                    <Plus className="h-3 w-3" />
                    Yönet
                  </button>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto p-1.5">
                {filteredTemplates.length === 0 ? (
                  <div className="px-3 py-5 text-center text-[12px] text-cx-text-muted">
                    {templates.length === 0
                      ? 'Henüz kayıtlı şablon yok.'
                      : 'Aramayla eşleşen şablon bulunamadı.'}
                  </div>
                ) : (
                  <ul className="space-y-0.5">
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
                          className="w-full rounded-lg px-3 py-2 pr-9 text-left transition-colors duration-150 hover:bg-cx-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-cx-text">
                              {tpl.title}
                            </span>
                            {tpl.category && (
                              <span className="shrink-0 rounded-md border border-cx-border/80 bg-cx-bg px-1.5 py-0.5 text-[10px] font-medium text-cx-text-muted">
                                {tpl.category}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-cx-text-secondary">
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
                          className="absolute right-1.5 top-2 rounded p-1 text-cx-text-muted opacity-0 transition-colors duration-150 hover:bg-cx-active hover:text-cx-text group-hover:opacity-100"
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

          <div
            className={`rounded-[18px] border border-cx-composer-border bg-cx-composer shadow-[0_2px_12px_rgba(0,0,0,0.22)] transition-colors duration-150 focus-within:border-cx-accent/65 ${
              isEmpty && !compact ? 'p-4' : compact ? 'p-3' : 'px-4 py-3'
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={isEmpty && !compact ? 2 : 1}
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
              className={`max-h-[184px] w-full resize-none overflow-y-auto bg-transparent text-cx-text placeholder-cx-text-muted outline-none ${
                compact ? 'text-[14px] leading-5' : 'text-[16px] leading-[1.55]'
              }`}
            />

            <div className="mt-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  title="Hazır şablon seç veya / yazarak filtrele"
                  onClick={() => setTemplateMenuOpen((open) => !open)}
                  className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] font-medium transition-colors duration-150 max-md:min-h-[44px] ${
                    menuVisible
                      ? 'border-cx-accent/55 bg-cx-active text-cx-accent'
                      : 'border-cx-border bg-cx-surface text-cx-text-secondary hover:bg-cx-hover hover:text-cx-text'
                  }`}
                >
                  <BookmarkCheck className="h-4 w-4 text-cx-accent" />
                  {!compact && <span>Şablonlar</span>}
                </button>
              </div>

              {isBusy ? (
                <button
                  type="button"
                  onClick={onStopRun}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[12px] bg-rose-600 px-3.5 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-rose-500 max-md:min-h-[44px]"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  {!compact && 'Durdur'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!input.trim()}
                  onClick={submit}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[12px] bg-cx-accent px-3.5 text-[13px] font-medium text-[#141416] transition-colors duration-150 hover:bg-cx-accent-hover disabled:cursor-not-allowed disabled:bg-cx-hover disabled:text-cx-text-muted disabled:opacity-65 max-md:min-h-[44px]"
                >
                  <Send className="h-4 w-4" />
                  {!compact && 'Gönder'}
                </button>
              )}
            </div>
          </div>

          {!compact && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] text-cx-text-muted">
              <span>Enter gönder · Shift+Enter yeni satır · / şablon · Alt+M harita</span>
              <span className="hidden @md:inline">Araç akışı canlı olarak haritaya yansır</span>
            </div>
          )}
        </div>
      </div>

      {/* Child 3: Error banner (when empty) + Starter Task Suggestion Cards */}
      {isEmpty && (
        <div className={`shrink-0 ${compact ? 'px-4 pb-6' : 'mb-auto px-4 pb-8 @md:px-8'}`}>
          <div className={`mx-auto space-y-3 ${compact ? 'max-w-none' : 'max-w-[880px]'}`}>
            {errorBannerNode}
            <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 @md:grid-cols-2'}`}>
              {starterCards.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSendMessage(item.prompt)}
                  className="group flex min-h-[82px] flex-col justify-between rounded-[13px] border border-cx-divider bg-cx-surface/85 px-4 py-3.5 text-left transition-colors duration-150 hover:border-cx-border hover:bg-cx-hover/85"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] font-medium text-cx-text @sm:text-[15px]">
                      {item.title}
                    </span>
                    {item.category && (
                      <span className="shrink-0 rounded-md border border-cx-border/80 bg-cx-bg/80 px-2 py-0.5 text-[11px] font-medium text-cx-text-muted">
                        {item.category}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 line-clamp-2 text-[13px] leading-[1.45] text-cx-text-secondary">
                    {item.prompt}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
