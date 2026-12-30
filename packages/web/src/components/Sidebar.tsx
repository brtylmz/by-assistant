import type { ConversationSummary, McpServerInfo } from '@by-assistant/shared';
import {
  BookmarkCheck,
  Bot,
  Check,
  Columns2,
  GripVertical,
  KeyRound,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Server,
  ShieldAlert,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';

export const CONV_DRAG_MIME = 'application/x-by-assistant-conv';

interface SidebarProps {
  collapsed?: boolean;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  openPaneIds?: (string | null)[];
  runningConversationIds?: Set<string>;
  approvalPendingConversationIds?: Set<string>;
  activeNotesCount: number;
  templatesCount: number;
  credentialsStoredCount?: number;
  credentialsEnvPlaintextCount?: number;
  servers: McpServerInfo[];
  onSelectConversation: (id: string) => void;
  onOpenInSplit?: (id: string) => void;
  onDragConversationStart?: (id: string) => void;
  onDragConversationEnd?: () => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onOpenTemplatesModal: () => void;
  onOpenNotesModal: () => void;
  onOpenCredentialsModal?: () => void;
  onOpenMcpModal: () => void;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'şimdi';
  if (min < 60) return `${min} dk`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs} sa`;
  const days = Math.floor(hrs / 24);
  return `${days} gün`;
}

export const Sidebar = memo(function Sidebar({
  collapsed = false,
  conversations,
  activeConversationId,
  openPaneIds = [],
  runningConversationIds,
  approvalPendingConversationIds,
  activeNotesCount,
  templatesCount,
  credentialsStoredCount = 0,
  credentialsEnvPlaintextCount = 0,
  servers,
  onSelectConversation,
  onOpenInSplit,
  onDragConversationStart,
  onDragConversationEnd,
  onNewConversation,
  onDeleteConversation,
  onOpenTemplatesModal,
  onOpenNotesModal,
  onOpenCredentialsModal,
  onOpenMcpModal,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLocaleLowerCase('tr-TR').includes(q));
  }, [conversations, searchQuery]);

  if (collapsed) {
    return null;
  }

  const readyServers = servers.filter(
    (s) => s.availableForActiveProvider && s.status === 'connected',
  ).length;
  const availableServers = servers.filter((s) => s.availableForActiveProvider).length;

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-slate-800/80 bg-slate-900/90 backdrop-blur-sm">
      <div className="flex items-center gap-3 border-b border-slate-800/80 px-4 py-3.5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/15 text-cyan-300 ring-1 ring-cyan-500/30">
          <Bot className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold tracking-tight text-slate-100">
            BY Assistant
          </h1>
          <p className="truncate text-[11px] text-slate-400">API Gateway &amp; On-Prem MCP</p>
        </div>
      </div>

      <div className="space-y-2 p-3">
        <button
          type="button"
          onClick={onNewConversation}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-cyan-500 active:scale-[0.99]"
        >
          <Plus className="h-4 w-4" />
          Yeni Sohbet
        </button>

        {conversations.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Sohbetlerde ara..."
              aria-label="Sohbetlerde ara"
              className="w-full rounded-lg border border-slate-800 bg-slate-950/75 py-1.5 pl-8 pr-7 text-xs text-slate-200 placeholder-slate-500 outline-none transition focus:border-cyan-500/50"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        <div className="flex items-center justify-between px-2 pb-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Sohbetler
          </span>
          <span
            className="text-[10px] text-slate-500"
            title="Sohbeti sağdaki alana sürükleyip bırakarak ekranı 4 panele kadar bölebilirsiniz"
          >
            Sürükle &amp; Böl (4)
          </span>
        </div>
        {conversations.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-slate-500">
            Henüz kayıtlı sohbet yok.
          </p>
        ) : filteredConversations.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-slate-500">
            &ldquo;{searchQuery}&rdquo; ile eşleşen sohbet yok.
          </p>
        ) : (
          <ul className="space-y-1">
            {filteredConversations.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const paneIndex = openPaneIds.indexOf(conv.id);
              const isOpenInSplit = openPaneIds.length > 1 && paneIndex !== -1;
              const isRunning = runningConversationIds?.has(conv.id) ?? false;
              const needsApproval = approvalPendingConversationIds?.has(conv.id) ?? false;
              const isConfirming = confirmDeleteId === conv.id;

              return (
                <li
                  key={conv.id}
                  draggable={!isConfirming}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(CONV_DRAG_MIME, conv.id);
                    e.dataTransfer.setData('text/plain', conv.id);
                    e.dataTransfer.effectAllowed = 'copyMove';
                    onDragConversationStart?.(conv.id);
                  }}
                  onDragEnd={() => {
                    onDragConversationEnd?.();
                  }}
                  className="group relative"
                >
                  <button
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    className={`flex w-full cursor-grab items-center gap-2 rounded-xl px-2 py-2 text-left text-sm transition active:cursor-grabbing ${
                      isConfirming ? 'pr-16' : 'pr-14'
                    } ${
                      isActive
                        ? 'bg-slate-800/95 text-slate-100 ring-1 ring-cyan-500/45 shadow-sm'
                        : isOpenInSplit
                          ? 'bg-slate-800/60 text-slate-200 ring-1 ring-slate-700/80'
                          : 'text-slate-400 hover:bg-slate-800/55 hover:text-slate-200'
                    }`}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-600 opacity-40 transition group-hover:text-slate-400 group-hover:opacity-100" />
                    {isRunning ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-400" />
                    ) : (
                      <MessageSquare
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? 'text-cyan-400' : 'text-slate-500'
                        }`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium">{conv.title}</span>
                        {isOpenInSplit && (
                          <span className="shrink-0 rounded bg-cyan-500/20 px-1 py-0.5 text-[9px] font-semibold text-cyan-300">
                            {paneIndex + 1}
                          </span>
                        )}
                        {needsApproval ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            <ShieldAlert className="h-2.5 w-2.5" />
                            Onay
                          </span>
                        ) : isRunning ? (
                          <span className="shrink-0 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                            Aktif
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {conv.messageCount} mesaj · {formatRelativeTime(conv.updatedAt)}
                      </div>
                    </div>
                  </button>

                  {isConfirming ? (
                    <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-lg border border-rose-500/40 bg-slate-950/95 p-0.5 shadow-lg">
                      <button
                        type="button"
                        title="Silmeyi onayla"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                          onDeleteConversation(conv.id);
                        }}
                        className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-rose-500"
                      >
                        <Check className="h-3 w-3" />
                        Sil
                      </button>
                      <button
                        type="button"
                        title="Vazgeç"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                        }}
                        className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                      {onOpenInSplit && !isOpenInSplit && (
                        <button
                          type="button"
                          title="Bölünmüş ekranda aç"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenInSplit(conv.id);
                          }}
                          className="rounded p-1 text-slate-500 transition hover:bg-cyan-500/15 hover:text-cyan-300"
                        >
                          <Columns2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        title="Sohbeti sil"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(conv.id);
                        }}
                        className="rounded p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1.5 border-t border-slate-800/80 p-3">
        <button
          type="button"
          onClick={onOpenTemplatesModal}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800/70"
        >
          <span className="flex min-w-0 items-center gap-2">
            <BookmarkCheck className="h-4 w-4 shrink-0 text-cyan-400" />
            <span className="truncate">Hazır Şablonlar</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-300">
            {templatesCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenNotesModal}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800/70"
        >
          <span className="flex min-w-0 items-center gap-2">
            <StickyNote className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="truncate">Notlar &amp; Prompt</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
            {activeNotesCount} aktif
          </span>
        </button>

        {onOpenCredentialsModal && (
          <button
            type="button"
            onClick={onOpenCredentialsModal}
            className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800/70"
          >
            <span className="flex min-w-0 items-center gap-2">
              <KeyRound className="h-4 w-4 shrink-0 text-violet-400" />
              <span className="truncate">Kimlik Bilgileri</span>
            </span>
            {credentialsEnvPlaintextCount > 0 ? (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                .env&apos;de {credentialsEnvPlaintextCount}
              </span>
            ) : (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-violet-500/15 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
                {credentialsStoredCount} kayıtlı
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenMcpModal}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800/70"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Server className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="truncate">MCP Bağlantıları</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
            {readyServers}/{availableServers} hazır
          </span>
        </button>
      </div>
    </aside>
  );
});
