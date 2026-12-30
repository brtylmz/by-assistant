import type { ConversationSummary, McpServerInfo } from '@by-assistant/shared';
import {
  BookmarkCheck,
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
import { CortexLogo } from './CortexLogo.js';

export const CONV_DRAG_MIME = 'application/x-by-assistant-conv';

interface SidebarProps {
  collapsed?: boolean;
  onCloseMobile?: () => void;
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
  onCloseMobile,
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

  const readyServers = servers.filter(
    (s) => s.availableForActiveProvider && s.status === 'connected',
  ).length;
  const availableServers = servers.filter((s) => s.availableForActiveProvider).length;

  if (collapsed) {
    return (
      <aside className="hidden h-full w-[60px] shrink-0 flex-col items-center border-r border-cx-divider bg-cx-sidebar transition-[width] duration-200 ease-out md:flex">
        <div className="flex h-[58px] w-full shrink-0 items-center justify-center border-b border-cx-divider">
          <div
            title="Cortex"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-cx-border bg-cx-surface text-cx-accent"
          >
            <CortexLogo className="h-5 w-5" />
          </div>
        </div>

        <div className="flex w-full flex-col items-center p-2.5">
          <button
            type="button"
            onClick={onNewConversation}
            title="Yeni Sohbet"
            aria-label="Yeni Sohbet"
            className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[#0891B2] text-cx-text transition-colors duration-150 hover:bg-cx-accent-hover"
          >
            <Plus className="h-[18px] w-[18px]" />
          </button>
        </div>

        <div className="flex-1" />

        <div className="flex w-full flex-col items-center gap-1 border-t border-cx-divider px-2 py-2.5">
          <button
            type="button"
            onClick={onOpenTemplatesModal}
            title={`Hazır Şablonlar (${templatesCount})`}
            aria-label="Hazır Şablonlar"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
          >
            <BookmarkCheck className="h-[18px] w-[18px] text-cx-accent" />
          </button>

          <button
            type="button"
            onClick={onOpenNotesModal}
            title={`Notlar & Prompt (${activeNotesCount} aktif)`}
            aria-label="Notlar & Prompt"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
          >
            <StickyNote className="h-[18px] w-[18px] text-cx-warning" />
          </button>

          {onOpenCredentialsModal && (
            <button
              type="button"
              onClick={onOpenCredentialsModal}
              title={
                credentialsEnvPlaintextCount > 0
                  ? `Kimlik Bilgileri (.env'de ${credentialsEnvPlaintextCount})`
                  : `Kimlik Bilgileri (${credentialsStoredCount} kayıtlı)`
              }
              aria-label="Kimlik Bilgileri"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
            >
              <KeyRound className="h-[18px] w-[18px] text-violet-400" />
            </button>
          )}

          <button
            type="button"
            onClick={onOpenMcpModal}
            title={`MCP Bağlantıları (${readyServers}/${availableServers} hazır)`}
            aria-label="MCP Bağlantıları"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
          >
            <Server className="h-[18px] w-[18px] text-cx-success" />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="fixed inset-y-0 left-0 z-40 flex h-full w-[272px] shrink-0 flex-col border-r border-cx-divider bg-cx-sidebar transition-[width] duration-200 ease-out md:static md:z-auto md:w-[256px] min-[1440px]:w-[280px]">
      <div className="flex h-[58px] shrink-0 items-center justify-between gap-2.5 border-b border-cx-divider px-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-cx-border bg-cx-surface text-cx-accent">
            <CortexLogo className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[16px] font-semibold leading-tight tracking-tight text-cx-text">
              Cortex
            </h1>
            <p className="mt-0.5 truncate text-[12px] leading-tight text-cx-text-secondary">
              AI &amp; MCP Çalışma Alanı
            </p>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Kenar çubuğunu kapat"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text md:hidden"
          >
            <X className="h-[18px] w-[18px]" />
          </button>
        )}
      </div>

      <div className="space-y-2.5 p-3">
        <button
          type="button"
          onClick={onNewConversation}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-[#0891B2] px-3.5 text-[14px] font-medium text-cx-text transition-colors duration-150 hover:bg-cx-accent-hover max-md:h-11"
        >
          <Plus className="h-[18px] w-[18px]" />
          Yeni Sohbet
        </button>

        {conversations.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cx-text-muted" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Sohbetlerde ara..."
              aria-label="Sohbetlerde ara"
              className="h-9 w-full rounded-lg border border-cx-border bg-cx-bg pl-9 pr-8 text-[13px] text-cx-text placeholder-cx-text-muted outline-none transition-colors duration-150 focus:border-cx-accent/60 max-md:h-10"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        <div className="flex items-center justify-between px-2 pb-1.5 pt-1">
          <span className="text-[11px] font-medium uppercase tracking-wider text-cx-text-muted">
            Sohbetler
          </span>
          <span
            className="text-[11px] text-cx-text-muted/75"
            title="Sohbeti sağdaki alana sürükleyip bırakarak ekranı 4 panele kadar bölebilirsiniz"
          >
            Sürükle &amp; Böl (4)
          </span>
        </div>
        {conversations.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-cx-text-muted">
            Henüz kayıtlı sohbet yok.
          </p>
        ) : filteredConversations.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-cx-text-muted">
            &ldquo;{searchQuery}&rdquo; ile eşleşen sohbet yok.
          </p>
        ) : (
          <ul className="space-y-0.5">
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
                    className={`flex min-h-[50px] w-full cursor-grab items-center gap-2 rounded-[10px] border px-2 py-2 text-left transition-colors duration-150 active:cursor-grabbing ${
                      isConfirming ? 'pr-16' : 'pr-14'
                    } ${
                      isActive
                        ? 'border-cx-accent/25 bg-cx-active text-cx-text'
                        : isOpenInSplit
                          ? 'border-cx-border/70 bg-cx-surface/80 text-cx-text'
                          : 'border-transparent text-cx-text-secondary hover:bg-cx-hover hover:text-cx-text'
                    }`}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-cx-text-muted/30 transition-colors duration-150 group-hover:text-cx-text-muted/75" />
                    {isRunning ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-cx-success" />
                    ) : (
                      <MessageSquare
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? 'text-cx-accent' : 'text-cx-text-muted'
                        }`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[14px] font-medium leading-snug">
                          {conv.title}
                        </span>
                        {isOpenInSplit && (
                          <span className="shrink-0 rounded bg-cx-accent/15 px-1 py-0.5 text-[10px] font-semibold text-cx-accent">
                            {paneIndex + 1}
                          </span>
                        )}
                        {needsApproval ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cx-warning">
                            <ShieldAlert className="h-2.5 w-2.5" />
                            Onay
                          </span>
                        ) : isRunning ? (
                          <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cx-success">
                            Aktif
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-[12px] text-cx-text-muted">
                        {conv.messageCount} mesaj · {formatRelativeTime(conv.updatedAt)}
                      </div>
                    </div>
                  </button>

                  {isConfirming ? (
                    <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-lg border border-rose-500/40 bg-cx-bg p-0.5">
                      <button
                        type="button"
                        title="Silmeyi onayla"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                          onDeleteConversation(conv.id);
                        }}
                        className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[11px] font-medium text-white transition-colors duration-150 hover:bg-rose-500"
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
                        className="rounded p-0.5 text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                      {onOpenInSplit && !isOpenInSplit && (
                        <button
                          type="button"
                          title="Bölünmüş ekranda aç"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenInSplit(conv.id);
                          }}
                          className="rounded p-1 text-cx-text-muted transition-colors duration-150 hover:bg-cx-accent/15 hover:text-cx-accent"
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
                        className="rounded p-1 text-cx-text-muted transition-colors duration-150 hover:bg-rose-500/15 hover:text-cx-error"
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

      <div className="space-y-0.5 border-t border-cx-divider px-2.5 py-2">
        <button
          type="button"
          onClick={onOpenTemplatesModal}
          className="flex h-10 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[14px] font-normal text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text max-md:h-11"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <BookmarkCheck className="h-[18px] w-[18px] shrink-0 text-cx-accent" />
            <span className="truncate">Hazır Şablonlar</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-md bg-cx-surface px-1.5 py-0.5 text-[11px] font-medium text-cx-text-muted">
            {templatesCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenNotesModal}
          className="flex h-10 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[14px] font-normal text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text max-md:h-11"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <StickyNote className="h-[18px] w-[18px] shrink-0 text-cx-warning" />
            <span className="truncate">Notlar &amp; Prompt</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-md bg-cx-surface px-1.5 py-0.5 text-[11px] font-medium text-cx-text-muted">
            {activeNotesCount} aktif
          </span>
        </button>

        {onOpenCredentialsModal && (
          <button
            type="button"
            onClick={onOpenCredentialsModal}
            className="flex h-10 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[14px] font-normal text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text max-md:h-11"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <KeyRound className="h-[18px] w-[18px] shrink-0 text-violet-400" />
              <span className="truncate">Kimlik Bilgileri</span>
            </span>
            {credentialsEnvPlaintextCount > 0 ? (
              <span className="shrink-0 whitespace-nowrap rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-cx-warning">
                .env&apos;de {credentialsEnvPlaintextCount}
              </span>
            ) : (
              <span className="shrink-0 whitespace-nowrap rounded-md bg-cx-surface px-1.5 py-0.5 text-[11px] font-medium text-cx-text-muted">
                {credentialsStoredCount} kayıtlı
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenMcpModal}
          className="flex h-10 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[14px] font-normal text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text max-md:h-11"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <Server className="h-[18px] w-[18px] shrink-0 text-cx-success" />
            <span className="truncate">MCP Bağlantıları</span>
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[11px] font-medium text-cx-success">
            {readyServers}/{availableServers} hazır
          </span>
        </button>
      </div>
    </aside>
  );
});
