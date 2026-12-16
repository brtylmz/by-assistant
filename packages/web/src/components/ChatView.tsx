import type { ChatMessage, PromptTemplate, ToolCallTrace } from '@by-assistant/shared';
import { BookmarkCheck, PenLine, Plus, Search, Send, Sparkles, Square } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MessageBubble } from './MessageBubble.js';

interface ChatViewProps {
  conversationId: string | null;
  messages: ChatMessage[];
  streamingMessage: ChatMessage | null;
  pendingApproval: { approvalId: string; toolCall: ToolCallTrace } | null;
  isBusy: boolean;
  errorBanner: string | null;
  compact?: boolean;
  templates?: PromptTemplate[];
  onOpenTemplatesModal?: () => void;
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
  onOpenTemplatesModal,
  onSendMessage,
  onStopRun,
  onApprovalDecision,
}: ChatViewProps) {
  const [draftsByConv, setDraftsByConv] = useState<Record<string, string>>({});
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [templateSearch, setTemplateSearch] = useState('');
  const templateMenuRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevConvIdRef = useRef<string | null>(conversationId);
  const needsInstantScrollRef = useRef(true);
  const isNearBottomRef = useRef(true);
  const draftKey = conversationId ?? '__new__';
  const input = draftsByConv[draftKey] ?? '';

  const setInput = (next: string) => {
    setDraftsByConv((prev) => ({ ...prev, [draftKey]: next }));
  };

  useEffect(() => {
    if (!templateMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTemplateMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [templateMenuOpen]);

  const filteredTemplates = templates.filter((tpl) => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      tpl.title.toLowerCase().includes(q) ||
      tpl.prompt.toLowerCase().includes(q) ||
      (tpl.category ?? '').toLowerCase().includes(q)
    );
  });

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

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
  };

  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    if (prevConvIdRef.current !== conversationId) {
      prevConvIdRef.current = conversationId;
      needsInstantScrollRef.current = true;
      isNearBottomRef.current = true;
    }

    if (needsInstantScrollRef.current) {
      el.scrollTop = el.scrollHeight;
      if (messages.length > 0 || streamingMessage) {
        needsInstantScrollRef.current = false;
      }
      return;
    }

    if (isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [conversationId, messages, streamingMessage, pendingApproval]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    isNearBottomRef.current = true;
    setDraftsByConv((prev) => ({ ...prev, [draftKey]: '' }));
    onSendMessage(trimmed);
  };

  const isEmpty = messages.length === 0 && !streamingMessage;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto ${compact ? 'px-3 py-4' : 'px-4 py-6 sm:px-8'}`}
      >
        <div className={`mx-auto space-y-5 ${compact ? 'max-w-none' : 'max-w-4xl space-y-6'}`}>
          {isEmpty ? (
            <div className={compact ? 'py-6' : 'py-12'}>
              <div className={compact ? 'mb-5 text-center' : 'mb-8 text-center'}>
                <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
                  <Sparkles className="h-5 w-5" />
                </div>
                <h2 className={`${compact ? 'text-base' : 'text-lg'} font-semibold text-slate-100`}>
                  On-Premise API Gateway Asistanına Hoş Geldin
                </h2>
                <p className="mx-auto mt-1.5 max-w-xl text-xs leading-relaxed text-slate-400 sm:text-sm">
                  Jira, Confluence, GitLab, Concourse CI/CD, lokal dosyalar, OpenSearch ve
                  InfluxDB v1 üzerinde MCP araçlarıyla analiz yapabilir; kod klonlayıp
                  düzenleyebilirim.
                </p>
              </div>

              <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'gap-3 sm:grid-cols-2'}`}>
                {starterCards.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSendMessage(item.prompt)}
                    className={`rounded-xl border border-slate-800 bg-slate-900/70 text-left transition hover:border-cyan-500/40 hover:bg-slate-900 ${compact ? 'p-3' : 'p-4'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-100">{item.title}</span>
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
              {messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  onSelectAskOption={(ans) => {
                    if (!isBusy) onSendMessage(ans);
                  }}
                />
              ))}

              {streamingMessage && (
                <MessageBubble
                  message={streamingMessage}
                  isStreaming
                  pendingApproval={pendingApproval}
                  onApprovalDecision={onApprovalDecision}
                  onSelectAskOption={(ans) => {
                    if (!isBusy) onSendMessage(ans);
                  }}
                />
              )}
            </>
          )}

          {errorBanner && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-3 text-xs text-rose-300">
              {errorBanner}
            </div>
          )}
        </div>
      </div>

      <div
        className={`border-t border-slate-800/80 bg-slate-950/95 ${compact ? 'px-3 py-2.5' : 'px-4 py-3 sm:px-8'}`}
      >
        <div ref={templateMenuRef} className={`relative mx-auto ${compact ? 'max-w-none' : 'max-w-4xl'}`}>
          {templateMenuOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl">
              <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <input
                  type="text"
                  autoFocus
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  placeholder="Şablon ara..."
                  className="flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
                />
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

          <div className="flex items-end gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2 focus-within:border-cyan-500/60">
            <button
              type="button"
              title="Hazır şablon seç ve hemen çalıştır"
              onClick={() => setTemplateMenuOpen((open) => !open)}
              className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                templateMenuOpen
                  ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:text-white'
              }`}
            >
              <BookmarkCheck className="h-3.5 w-3.5 text-cyan-400" />
              {!compact && <span>Şablonlar</span>}
            </button>
            <textarea
              rows={compact ? 1 : 2}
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
                  ? 'Mesaj yazın (Enter ile gönder)...'
                  : 'Görev verin (örn: APIGW takım ticketlarını getir, şu repoyu clone al, OpenSearch loglarını incele...)'
              }
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-slate-100 placeholder-slate-500 outline-none"
            />
            {isBusy ? (
              <button
                type="button"
                onClick={onStopRun}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white transition hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                {!compact && 'Durdur'}
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={submit}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-cyan-600 px-3 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                {!compact && 'Gönder'}
              </button>
            )}
          </div>
          {!compact && (
            <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
              <span>Enter ile gönder · Shift+Enter yeni satır</span>
              <span>Tüm araç çağrıları mesaj içinde canlı olarak listelenir</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
