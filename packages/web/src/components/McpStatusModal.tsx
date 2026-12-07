import type { McpServerInfo } from '@by-assistant/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Power,
  PowerOff,
  RefreshCw,
  Server,
  Wrench,
  X,
} from 'lucide-react';
import { useState } from 'react';

interface McpStatusModalProps {
  open: boolean;
  servers: McpServerInfo[];
  onClose: () => void;
  onReconnect: (serverId: string) => Promise<void>;
  onToggleServer: (serverId: string, enabled: boolean) => Promise<void>;
  onToggleAllServers: (enabled: boolean) => Promise<void>;
}

export function McpStatusModal({
  open,
  servers,
  onClose,
  onReconnect,
  onToggleServer,
  onToggleAllServers,
}: McpStatusModalProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [togglingAll, setTogglingAll] = useState(false);

  if (!open) return null;

  const enabledCount = servers.filter((s) => s.enabled).length;
  const activeToolsCount = servers
    .filter((s) => s.enabled)
    .reduce((sum, s) => sum + s.tools.length, 0);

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

  const handleToggleAll = async (enabled: boolean) => {
    setTogglingAll(true);
    try {
      await onToggleAllServers(enabled);
    } finally {
      setTogglingAll(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                MCP Sunucuları & Araçlar
              </h2>
              <p className="text-xs text-slate-400">
                {enabledCount}/{servers.length} sunucu açık · {activeToolsCount} aktif araç LLM'e sunuluyor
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
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="grid flex-1 gap-3 overflow-y-auto p-5 md:grid-cols-2">
          {servers.map((s) => {
            const isExpanded = expandedId === s.id;
            const isBusy = togglingId === s.id || togglingAll;
            const statusBadge = (() => {
              switch (s.status) {
                case 'disabled':
                  return (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-400">
                      <PowerOff className="h-3 w-3" />
                      Kapalı
                    </span>
                  );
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
                  s.enabled
                    ? 'border-slate-800 bg-slate-950/70'
                    : 'border-slate-800/60 bg-slate-950/30 opacity-70'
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

                {s.enabled && s.missingEnvVars.length > 0 && (
                  <div className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5 text-[11px] text-amber-300">
                    <div className="font-semibold">Eksik .env Değişkenleri:</div>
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

                <div className="mt-3 border-t border-slate-800/80 pt-2.5">
                  {s.enabled ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : s.id)}
                        className="flex w-full items-center justify-between text-xs font-medium text-slate-300 hover:text-white"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Wrench className="h-3.5 w-3.5 text-cyan-400" />
                          Keşfedilen Araçlar ({s.tools.length})
                        </span>
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {isExpanded && (
                        <ul className="mt-2 space-y-1.5">
                          {s.tools.map((t) => (
                            <li
                              key={t.fullName}
                              className="rounded-lg border border-slate-800/80 bg-slate-900/70 p-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <code className="font-mono text-[11px] font-semibold text-cyan-300">
                                  {t.name}
                                </code>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    t.risk === 'write'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {t.risk === 'write' ? 'WRITE' : 'READ'}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-slate-400">{t.description}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    <div className="text-[11px] text-slate-500">
                      Bu MCP sunucusu şu anda kapalı. Araçları sohbete dahil edilmiyor.
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
