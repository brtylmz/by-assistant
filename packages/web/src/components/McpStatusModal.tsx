import type { LlmProvider, McpServerInfo } from '@by-assistant/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Power,
  PowerOff,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';

interface McpStatusModalProps {
  open: boolean;
  activeProvider: LlmProvider;
  servers: McpServerInfo[];
  onClose: () => void;
  onReconnect: (serverId: string) => Promise<void>;
  onToggleServer: (serverId: string, enabled: boolean) => Promise<void>;
  onToggleAllServers: (enabled: boolean) => Promise<void>;
  onToggleTool: (serverId: string, toolName: string, enabled: boolean) => Promise<void>;
  onToggleAllServerTools: (serverId: string, enabled: boolean) => Promise<void>;
  onToggleCopilotAccess: (serverId: string, allowed: boolean) => Promise<void>;
  onOpenCredentialsModal?: (initialSearch?: string) => void;
}

export function McpStatusModal({
  open,
  activeProvider,
  servers,
  onClose,
  onReconnect,
  onToggleServer,
  onToggleAllServers,
  onToggleTool,
  onToggleAllServerTools,
  onToggleCopilotAccess,
  onOpenCredentialsModal,
}: McpStatusModalProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [togglingToolKey, setTogglingToolKey] = useState<string | null>(null);
  const [togglingServerToolsId, setTogglingServerToolsId] = useState<string | null>(null);
  const [togglingAll, setTogglingAll] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const enabledCount = servers.filter((s) => s.enabled).length;
  const availableCount = servers.filter((s) => s.availableForActiveProvider).length;
  const availableServers = servers.filter((s) => s.availableForActiveProvider);
  const activeToolsCount = availableServers.reduce(
    (sum, s) => sum + s.tools.filter((t) => t.enabled).length,
    0,
  );
  const totalAvailableToolsCount = availableServers.reduce(
    (sum, s) => sum + s.tools.length,
    0,
  );

  const normalizedSearch = searchQuery.trim().toLocaleLowerCase('tr-TR');
  const filteredEntries = servers
    .map((s) => {
      if (!normalizedSearch) {
        return { server: s, serverMetaMatched: false, matchingTools: s.tools };
      }
      const serverMetaMatched =
        s.id.toLocaleLowerCase('tr-TR').includes(normalizedSearch) ||
        s.label.toLocaleLowerCase('tr-TR').includes(normalizedSearch) ||
        s.description.toLocaleLowerCase('tr-TR').includes(normalizedSearch);
      const matchingTools = s.tools.filter(
        (t) =>
          t.name.toLocaleLowerCase('tr-TR').includes(normalizedSearch) ||
          t.description.toLocaleLowerCase('tr-TR').includes(normalizedSearch),
      );
      if (!serverMetaMatched && matchingTools.length === 0) return null;
      return {
        server: s,
        serverMetaMatched,
        matchingTools: serverMetaMatched && matchingTools.length === 0 ? s.tools : matchingTools,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleReconnect = async (id: string) => {
    setReconnectingId(id);
    try {
      await onReconnect(id);
    } finally {
      setReconnectingId(null);
    }
  };

  const handleToggle = async (id: string, nextEnabled: boolean) => {
    setTogglingId(id);
    try {
      await onToggleServer(id, nextEnabled);
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggleTool = async (
    serverId: string,
    toolName: string,
    fullName: string,
    nextEnabled: boolean,
  ) => {
    setTogglingToolKey(fullName);
    try {
      await onToggleTool(serverId, toolName, nextEnabled);
    } finally {
      setTogglingToolKey(null);
    }
  };

  const handleToggleAllServerTools = async (serverId: string, enabled: boolean) => {
    setTogglingServerToolsId(serverId);
    try {
      await onToggleAllServerTools(serverId, enabled);
    } finally {
      setTogglingServerToolsId(null);
    }
  };

  const handleToggleAll = async (enabled: boolean) => {
    setTogglingAll(true);
    try {
      await onToggleAllServers(enabled);
    } finally {
      setTogglingAll(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                MCP Sunucuları &amp; Araçlar
              </h2>
              <p className="text-xs text-slate-400">
                {availableCount}/{servers.length} aktif (
                {activeToolsCount < totalAvailableToolsCount
                  ? `${activeToolsCount}/${totalAvailableToolsCount} aktif araç`
                  : `${activeToolsCount} araç`}
                ) · Sağlayıcı:{' '}
                <span className="font-semibold text-slate-200">
                  {activeProvider === 'copilot' ? 'GitHub Copilot CLI' : 'LiteLLM'}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={togglingAll || enabledCount === servers.length}
              onClick={() => handleToggleAll(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40"
            >
              <Power className="h-3.5 w-3.5" />
              Tümünü Aç
            </button>
            <button
              type="button"
              disabled={togglingAll || enabledCount === 0}
              onClick={() => handleToggleAll(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
            >
              <PowerOff className="h-3.5 w-3.5" />
              Tümünü Kapat
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-800/80 bg-slate-950/60 px-5 py-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Sunucu veya araç ara (örn: gitlab, get_project, search_logs)..."
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-7 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-slate-500">
            {filteredEntries.length} sunucu
          </span>
        </div>

        {activeProvider === 'copilot' && (
          <div className="flex items-center gap-2.5 border-b border-sky-500/20 bg-sky-950/25 px-5 py-2.5 text-xs text-sky-200">
            <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
            <span>
              <strong>Copilot CLI Modu:</strong> Şirket içi on-prem araçlar (Jira, Confluence, GitLab, OpenSearch, InfluxDB, Outlook) güvenlik nedeniyle varsayılan olarak kapalıdır. İsterseniz kartların altındaki <strong>Copilot Erişimi</strong> kutusuyla tek tek açabilirsiniz.
            </span>
          </div>
        )}

        <div className="grid flex-1 gap-3 overflow-y-auto p-5 md:grid-cols-2">
          {filteredEntries.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-800 px-4 py-10 text-center text-xs text-slate-500">
              &ldquo;{searchQuery}&rdquo; ile eşleşen MCP sunucusu veya araç bulunamadı.
            </div>
          ) : null}
          {filteredEntries.map(({ server: s, serverMetaMatched, matchingTools }) => {
            const autoExpandForToolMatch =
              Boolean(normalizedSearch) && !serverMetaMatched && matchingTools.length > 0;
            const isExpanded = autoExpandForToolMatch || expandedIds.has(s.id);
            const displayedTools = autoExpandForToolMatch ? matchingTools : s.tools;
            const isBusy = togglingId === s.id || togglingAll;
            const isServerToolsBusy = togglingServerToolsId === s.id || isBusy;
            const enabledToolsCount = s.tools.filter((t) => t.enabled).length;
            const totalToolsCount = s.tools.length;
            const blockedByCopilot =
              s.enabled && activeProvider === 'copilot' && !s.copilotAllowed;

            const statusBadge = (() => {
              if (!s.enabled) {
                return (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-400">
                    <PowerOff className="h-3 w-3" />
                    Kapalı
                  </span>
                );
              }
              if (blockedByCopilot) {
                return (
                  <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/15 px-2 py-0.5 text-[11px] font-medium text-violet-300">
                    <Lock className="h-3 w-3" />
                    Copilot&apos;ta Kapalı
                  </span>
                );
              }
              switch (s.status) {
                case 'connected':
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      Bağlı & Hazır
                    </span>
                  );
                case 'unconfigured':
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                      <AlertCircle className="h-3 w-3" />
                      Yapılandırılmamış
                    </span>
                  );
                default:
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                      <AlertCircle className="h-3 w-3" />
                      Hata
                    </span>
                  );
              }
            })();

            return (
              <div
                key={s.id}
                className={`flex flex-col rounded-xl border p-4 transition ${
                  s.availableForActiveProvider
                    ? 'border-slate-800 bg-slate-950/70'
                    : 'border-slate-800/60 bg-slate-950/30 opacity-75'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{s.label}</h3>
                      {statusBadge}
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{s.description}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={!s.enabled || reconnectingId === s.id || isBusy}
                      onClick={() => handleReconnect(s.id)}
                      title={s.enabled ? 'Yeniden Bağlan' : 'Önce sunucuyu açın'}
                      className="rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          reconnectingId === s.id ? 'animate-spin' : ''
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={s.enabled}
                      disabled={isBusy}
                      onClick={() => handleToggle(s.id, !s.enabled)}
                      title={s.enabled ? 'MCP sunucusunu kapat' : 'MCP sunucusunu aç'}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition ${
                        s.enabled
                          ? 'border-emerald-500/50 bg-emerald-600'
                          : 'border-slate-700 bg-slate-800'
                      } disabled:cursor-wait disabled:opacity-50`}
                    >
                      {togglingId === s.id ? (
                        <Loader2 className="mx-auto h-3.5 w-3.5 animate-spin text-white" />
                      ) : (
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                            s.enabled ? 'translate-x-5.5' : 'translate-x-1'
                          }`}
                        />
                      )}
                    </button>
                  </div>
                </div>

                {s.enabled && !blockedByCopilot && s.missingEnvVars.length > 0 && (
                  <div className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5 text-[11px] text-amber-300">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Eksik .env Değişkenleri:</span>
                      {onOpenCredentialsModal && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenCredentialsModal(s.id);
                          }}
                          className="shrink-0 font-semibold text-emerald-300 hover:underline"
                        >
                          Kimlik Bilgilerini Gir →
                        </button>
                      )}
                    </div>
                    <ul className="mt-1 list-disc pl-4 font-mono">
                      {s.missingEnvVars.map((envName) => (
                        <li key={envName}>{envName}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.error && (
                  <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-950/30 p-2.5 text-[11px] text-rose-300">
                    {s.error}
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between border-t border-slate-800/80 pt-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={s.copilotAllowed}
                      onChange={(e) => onToggleCopilotAccess(s.id, e.target.checked)}
                      className="h-3.5 w-3.5 accent-violet-500"
                    />
                    <span>Copilot Erişimi</span>
                  </label>

                  {s.enabled && (
                    <button
                      type="button"
                      onClick={() => toggleExpanded(s.id)}
                      className={`inline-flex items-center gap-1 text-xs font-medium hover:text-white ${
                        enabledToolsCount === 0 && totalToolsCount > 0
                          ? 'text-amber-300'
                          : 'text-slate-300'
                      }`}
                    >
                      <Wrench
                        className={`h-3.5 w-3.5 ${
                          enabledToolsCount === 0 && totalToolsCount > 0
                            ? 'text-amber-400'
                            : 'text-cyan-400'
                        }`}
                      />
                      {enabledToolsCount < totalToolsCount
                        ? `Araçlar (${enabledToolsCount}/${totalToolsCount})`
                        : `Araçlar (${totalToolsCount})`}
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>

                {s.enabled && isExpanded && (
                  <div className="mt-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-slate-900/50 px-2.5 py-1.5 text-[11px]">
                      <span className="text-slate-400">
                        {enabledToolsCount}/{totalToolsCount} araç aktif
                        {autoExpandForToolMatch && (
                          <span className="ml-1.5 text-cyan-400">
                            · {matchingTools.length}/{totalToolsCount} eşleşen araç
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isServerToolsBusy || enabledToolsCount === totalToolsCount}
                          onClick={() => handleToggleAllServerTools(s.id, true)}
                          className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40"
                        >
                          Tümünü Aç
                        </button>
                        <button
                          type="button"
                          disabled={isServerToolsBusy || enabledToolsCount === 0}
                          onClick={() => handleToggleAllServerTools(s.id, false)}
                          className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
                        >
                          Tümünü Kapat
                        </button>
                      </div>
                    </div>

                    <ul className="space-y-1.5">
                      {displayedTools.map((t) => {
                        const isToolBusy = togglingToolKey === t.fullName || isServerToolsBusy;
                        return (
                          <li
                            key={t.fullName}
                            className={`rounded-lg border p-2 transition ${
                              t.enabled
                                ? 'border-slate-800/80 bg-slate-900/70'
                                : 'border-slate-800/40 bg-slate-950/50 opacity-65'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <code
                                className={`min-w-0 truncate font-mono text-[11px] font-semibold ${
                                  t.enabled ? 'text-cyan-300' : 'text-slate-400 line-through'
                                }`}
                              >
                                {t.name}
                              </code>
                              <div className="flex shrink-0 items-center gap-2">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    t.risk === 'write'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {t.risk === 'write' ? 'WRITE' : 'READ'}
                                </span>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={t.enabled}
                                  aria-label={`${t.name} aracını ${t.enabled ? 'kapat' : 'aç'}`}
                                  disabled={isToolBusy}
                                  onClick={() =>
                                    handleToggleTool(s.id, t.name, t.fullName, !t.enabled)
                                  }
                                  title={t.enabled ? 'Aracı kapat' : 'Aracı aç'}
                                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition ${
                                    t.enabled
                                      ? 'border-emerald-500/50 bg-emerald-600'
                                      : 'border-slate-700 bg-slate-800'
                                  } disabled:cursor-wait disabled:opacity-50`}
                                >
                                  {togglingToolKey === t.fullName ? (
                                    <Loader2 className="mx-auto h-3 w-3 animate-spin text-white" />
                                  ) : (
                                    <span
                                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                                        t.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                                      }`}
                                    />
                                  )}
                                </button>
                              </div>
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-400">{t.description}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
