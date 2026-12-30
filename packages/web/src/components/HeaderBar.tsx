import type { ApprovalMode, ModelOption } from '@by-assistant/shared';
import {
  AlertTriangle,
  Cpu,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';

import { memo } from 'react';

interface HeaderBarProps {
  modelOptions: ModelOption[];
  activeModel: string;
  litellmConfigured: boolean;
  copilotAvailable: boolean;
  approvalMode: ApprovalMode;
  viewMode: 'chat' | 'map';
  activeToolCallsCount?: number;
  runningRunsCount?: number;
  sidebarCollapsed?: boolean;
  splitPaneCount?: number;
  onToggleSidebar?: () => void;
  onChangeViewMode: (mode: 'chat' | 'map') => void;
  onResetSinglePane?: () => void;
  onChangeModel: (model: string) => void;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
}

export const HeaderBar = memo(function HeaderBar({
  modelOptions,
  activeModel,
  litellmConfigured,
  copilotAvailable,
  approvalMode,
  viewMode,
  activeToolCallsCount = 0,
  runningRunsCount = 0,
  sidebarCollapsed = false,
  splitPaneCount = 1,
  onToggleSidebar,
  onChangeViewMode,
  onResetSinglePane,
  onChangeModel,
  onChangeApprovalMode,
}: HeaderBarProps) {
  const isCopilotActive = activeModel.toLowerCase().startsWith('copilot:');
  const litellmOpts = modelOptions.filter((m) => m.provider === 'litellm');
  const copilotOpts = modelOptions.filter((m) => m.provider === 'copilot');

  const hasActiveInList = modelOptions.some((m) => m.id === activeModel);
  const hasLiveActivity = activeToolCallsCount > 0 || runningRunsCount > 0;

  return (
    <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800/80 bg-slate-950/85 px-4 py-2.5 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-2.5">
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? 'Kenar çubuğunu aç (Ctrl+B)' : 'Kenar çubuğunu gizle (Ctrl+B)'}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/90 text-slate-400 transition hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}

        {/* Chat <-> Interactive Workflow Map Switcher */}
        <div
          className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900/90 p-0.5 shadow-inner"
          role="tablist"
          aria-label="Görünüm seçimi"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'chat'}
            onClick={() => onChangeViewMode('chat')}
            title="Sohbet Ekranı (Alt+M)"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              viewMode === 'chat'
                ? 'bg-slate-800 text-white shadow-sm ring-1 ring-slate-700/80'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5 text-cyan-400" />
            <span>Sohbet</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'map'}
            onClick={() => onChangeViewMode('map')}
            title="Canlı LLM & MCP Haritası (Alt+M)"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              viewMode === 'map'
                ? 'bg-emerald-600/25 text-emerald-200 shadow-sm ring-1 ring-emerald-500/45'
                : 'text-slate-400 hover:text-emerald-200'
            }`}
          >
            <Network
              className={`h-3.5 w-3.5 ${
                hasLiveActivity || viewMode === 'map' ? 'text-emerald-400' : 'text-slate-400'
              }`}
            />
            <span>Canlı Harita</span>
            {hasLiveActivity && (
              <span className="ml-0.5 inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                {activeToolCallsCount > 0 ? activeToolCallsCount : runningRunsCount}
              </span>
            )}
          </button>
        </div>

        <div className="hidden h-5 w-px bg-slate-800/80 sm:block" />

        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 transition focus-within:border-cyan-500/50">
          {isCopilotActive ? (
            <Sparkles className="h-3.5 w-3.5 text-sky-400" />
          ) : (
            <Cpu className="h-3.5 w-3.5 text-cyan-400" />
          )}
          <span className="hidden text-xs text-slate-400 sm:inline">Model:</span>
          <select
            value={activeModel}
            onChange={(e) => onChangeModel(e.target.value)}
            aria-label="Aktif model"
            className="max-w-[200px] truncate bg-transparent text-xs font-medium text-slate-100 outline-none"
          >
            {!hasActiveInList && activeModel && (
              <option value={activeModel} className="bg-slate-900 text-slate-100">
                {activeModel}
              </option>
            )}
            {litellmOpts.length > 0 && (
              <optgroup label="LiteLLM (Şirket On-Prem)" className="bg-slate-900 text-slate-400">
                {litellmOpts.map((m) => (
                  <option key={m.id} value={m.id} className="bg-slate-900 text-slate-100">
                    {m.label}
                  </option>
                ))}
              </optgroup>
            )}
            {copilotOpts.length > 0 && (
              <optgroup label="GitHub Copilot CLI" className="bg-slate-900 text-slate-400">
                {copilotOpts.map((m) => (
                  <option key={m.id} value={m.id} className="bg-slate-900 text-slate-100">
                    {m.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        {isCopilotActive ? (
          <div className="hidden items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200 xl:flex">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span>
              {copilotAvailable
                ? 'Copilot CLI aktif · Şirket içi MCP kısıtlı'
                : 'Copilot CLI PATH içinde bulunamadı'}
            </span>
          </div>
        ) : (
          !litellmConfigured && (
            <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">LiteLLM .env eksik</span>
            </div>
          )
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {viewMode === 'chat' && splitPaneCount > 1 && (
          <div className="flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-200">
            <LayoutGrid className="h-3.5 w-3.5 text-cyan-400" />
            <span className="font-medium">{splitPaneCount}/4 Ekran</span>
            {onResetSinglePane && (
              <button
                type="button"
                onClick={onResetSinglePane}
                title="Tek ekrana dön"
                className="ml-1 inline-flex items-center gap-1 rounded bg-slate-900/80 px-1.5 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
              >
                <Maximize2 className="h-3 w-3" />
                Tek Ekran
              </button>
            )}
          </div>
        )}

        <div
          className="flex items-center gap-2"
          title="Okuma araçları her zaman otomatik çalışır. Yazma işlemleri (dosya düzenleme, Jira kart/yorum, git clone/exec) seçilen moda göre onay ister."
        >
          <span className="hidden text-xs text-slate-400 md:inline">Yazma Onayı:</span>
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
            <button
              type="button"
              onClick={() => onChangeApprovalMode('ask')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                approvalMode === 'ask'
                  ? 'bg-cyan-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Onay Sor</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeApprovalMode('auto')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                approvalMode === 'auto'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Otomatik</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
});
