import type { AgentMode, ApprovalMode, ModelOption } from '@by-assistant/shared';
import {
  AlertTriangle,
  Cpu,
  GitFork,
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
  agentMode?: AgentMode;
  subagentModel?: string;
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
  onChangeAgentMode?: (mode: AgentMode) => void;
  onChangeSubagentModel?: (model: string) => void;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
}

export const HeaderBar = memo(function HeaderBar({
  modelOptions,
  activeModel,
  agentMode = 'single',
  subagentModel = '',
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
  onChangeAgentMode,
  onChangeSubagentModel,
  onChangeApprovalMode,
}: HeaderBarProps) {
  const isCopilotActive = activeModel.toLowerCase().startsWith('copilot:');
  const isOrchestrator = !isCopilotActive && agentMode === 'orchestrator';
  const litellmOpts = modelOptions.filter((m) => m.provider === 'litellm');
  const copilotOpts = modelOptions.filter((m) => m.provider === 'copilot');

  const hasActiveInList = modelOptions.some((m) => m.id === activeModel);
  const effectiveSubagentModel = subagentModel.trim() || activeModel;
  const hasSubInList = litellmOpts.some((m) => m.id === effectiveSubagentModel);
  const hasLiveActivity = activeToolCallsCount > 0 || runningRunsCount > 0;

  return (
    <header className="flex min-h-[58px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-cx-divider bg-cx-header px-3.5 py-2 lg:flex-nowrap lg:gap-x-6 lg:px-5">
      {/* Left group: Sidebar toggle + Chat / Map segmented control */}
      <div className="flex shrink-0 items-center gap-2.5">
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={
              sidebarCollapsed ? 'Kenar çubuğunu aç (Ctrl+B)' : 'Kenar çubuğunu gizle (Ctrl+B)'
            }
            aria-label={sidebarCollapsed ? 'Kenar çubuğunu aç' : 'Kenar çubuğunu gizle'}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-transparent text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text max-md:h-10 max-md:w-10"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-[18px] w-[18px]" />
            ) : (
              <PanelLeftClose className="h-[18px] w-[18px]" />
            )}
          </button>
        )}

        <div
          className="inline-flex h-9 items-center rounded-[10px] border border-cx-divider bg-cx-bg p-0.5 max-md:h-10"
          role="tablist"
          aria-label="Görünüm seçimi"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'chat'}
            onClick={() => onChangeViewMode('chat')}
            title="Sohbet Ekranı (Alt+M)"
            className={`inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[13px] font-medium transition-colors duration-150 sm:px-3 max-md:h-9 ${
              viewMode === 'chat'
                ? 'border-cx-border/80 bg-cx-surface text-cx-text'
                : 'border-transparent text-cx-text-muted hover:text-cx-text'
            }`}
          >
            <MessageSquare
              className={`h-4 w-4 ${viewMode === 'chat' ? 'text-cx-accent' : 'text-cx-text-muted'}`}
            />
            <span>Sohbet</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'map'}
            onClick={() => onChangeViewMode('map')}
            title="Canlı LLM & MCP Haritası (Alt+M)"
            className={`inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[13px] font-medium transition-colors duration-150 sm:px-3 max-md:h-9 ${
              viewMode === 'map'
                ? 'border-cx-success/30 bg-cx-success/15 text-cx-success'
                : 'border-transparent text-cx-text-muted hover:text-cx-text'
            }`}
          >
            <Network
              className={`h-4 w-4 ${
                hasLiveActivity || viewMode === 'map' ? 'text-cx-success' : 'text-cx-text-muted'
              }`}
            />
            <span>Canlı Harita</span>
            {hasLiveActivity && (
              <span className="ml-0.5 inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-cx-success">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cx-success" />
                {activeToolCallsCount > 0 ? activeToolCallsCount : runningRunsCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Center group: Mode toggle + Model selector(s) + existing warning/status badges */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-start gap-2 lg:justify-center">
        {!isCopilotActive && onChangeAgentMode && (
          <div
            className="inline-flex h-9 shrink-0 items-center rounded-[10px] border border-cx-divider bg-cx-bg p-0.5 max-md:h-10"
            role="group"
            aria-label="Ajan çalışma modu"
            title="Tek model modunda tüm işlemleri seçili model yürütür. Orkestratör modunda üst model, araştırma görevlerini paralel alt ajanlarla alt modele devredebilir."
          >
            <button
              type="button"
              onClick={() => onChangeAgentMode('single')}
              className={`inline-flex h-8 items-center gap-1 rounded-[7px] border px-2 text-[12px] font-medium transition-colors duration-150 max-md:h-9 ${
                agentMode === 'single'
                  ? 'border-cx-border/80 bg-cx-surface text-cx-text'
                  : 'border-transparent text-cx-text-muted hover:text-cx-text'
              }`}
            >
              <span>Tek</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeAgentMode('orchestrator')}
              className={`inline-flex h-8 items-center gap-1 rounded-[7px] border px-2 text-[12px] font-medium transition-colors duration-150 max-md:h-9 ${
                agentMode === 'orchestrator'
                  ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                  : 'border-transparent text-cx-text-muted hover:text-cx-text'
              }`}
            >
              <GitFork className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Orkestratör</span>
            </button>
          </div>
        )}

        <div className="flex h-9 max-w-full items-center gap-2 rounded-lg border border-cx-border bg-cx-surface px-2.5 transition-colors duration-150 focus-within:border-cx-accent/60 max-md:h-10">
          {isCopilotActive ? (
            <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
          ) : (
            <Cpu className="h-4 w-4 shrink-0 text-cx-accent" />
          )}
          <span className="hidden text-[12px] text-cx-text-muted sm:inline">
            {isOrchestrator ? 'Üst:' : 'Model:'}
          </span>
          <select
            value={activeModel}
            onChange={(e) => onChangeModel(e.target.value)}
            aria-label={isOrchestrator ? 'Üst (orkestratör) model' : 'Aktif model'}
            className={`${isOrchestrator ? 'max-w-[140px] sm:max-w-[165px]' : 'max-w-[180px] sm:max-w-[220px]'} truncate bg-transparent text-[13px] font-medium text-cx-text outline-none`}
          >
            {!hasActiveInList && activeModel && (
              <option value={activeModel} className="bg-[#1C1C1F] text-[#ECECEE]">
                {activeModel}
              </option>
            )}
            {litellmOpts.length > 0 && (
              <optgroup label="LiteLLM (Şirket On-Prem)" className="bg-[#1C1C1F] text-[#A1A1AA]">
                {litellmOpts.map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#1C1C1F] text-[#ECECEE]">
                    {m.label}
                  </option>
                ))}
              </optgroup>
            )}
            {copilotOpts.length > 0 && (
              <optgroup label="GitHub Copilot CLI" className="bg-[#1C1C1F] text-[#A1A1AA]">
                {copilotOpts.map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#1C1C1F] text-[#ECECEE]">
                    {m.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        {isOrchestrator && onChangeSubagentModel && (
          <div className="flex h-9 max-w-full items-center gap-2 rounded-lg border border-violet-500/35 bg-cx-surface px-2.5 transition-colors duration-150 focus-within:border-violet-400/70 max-md:h-10">
            <GitFork className="h-3.5 w-3.5 shrink-0 text-violet-300" />
            <span className="hidden text-[12px] text-violet-300 sm:inline">Alt:</span>
            <select
              value={effectiveSubagentModel}
              onChange={(e) => onChangeSubagentModel(e.target.value)}
              aria-label="Alt (subagent) model"
              className="max-w-[140px] truncate bg-transparent text-[13px] font-medium text-cx-text outline-none sm:max-w-[165px]"
            >
              {!hasSubInList && effectiveSubagentModel && (
                <option value={effectiveSubagentModel} className="bg-[#1C1C1F] text-[#ECECEE]">
                  {effectiveSubagentModel}
                </option>
              )}
              {litellmOpts.length > 0 && (
                <optgroup label="LiteLLM (Alt Ajan Modeli)" className="bg-[#1C1C1F] text-[#A1A1AA]">
                  {litellmOpts.map((m) => (
                    <option key={m.id} value={m.id} className="bg-[#1C1C1F] text-[#ECECEE]">
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        )}

        {isCopilotActive ? (
          <div className="hidden h-9 items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 text-[12px] text-sky-200 xl:flex">
            <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
            <span className="truncate">
              {copilotAvailable
                ? 'Copilot CLI aktif · Şirket içi MCP kısıtlı'
                : 'Copilot CLI PATH içinde bulunamadı'}
            </span>
          </div>
        ) : (
          !litellmConfigured && (
            <div className="flex h-9 items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-[12px] text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="truncate">LiteLLM .env eksik</span>
            </div>
          )
        )}
      </div>

      {/* Right group: Split indicator + Approval mode */}
      <div className="flex shrink-0 items-center gap-3">
        {viewMode === 'chat' && splitPaneCount > 1 && (
          <div className="flex h-9 items-center gap-1.5 rounded-lg border border-cx-accent/30 bg-cx-accent/10 px-2.5 text-[12px] text-cx-accent">
            <LayoutGrid className="h-4 w-4" />
            <span className="font-medium">{splitPaneCount}/4 Ekran</span>
            {onResetSinglePane && (
              <button
                type="button"
                onClick={onResetSinglePane}
                title="Tek ekrana dön"
                className="ml-1 inline-flex items-center gap-1 rounded bg-cx-surface px-1.5 py-0.5 text-[11px] text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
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
          <span className="hidden text-[13px] text-cx-text-muted xl:inline">Yazma Onayı:</span>
          <div className="inline-flex h-9 items-center rounded-[10px] border border-cx-divider bg-cx-bg p-0.5 max-md:h-10">
            <button
              type="button"
              onClick={() => onChangeApprovalMode('ask')}
              aria-label="Onay Sor"
              className={`flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] font-medium transition-colors duration-150 max-md:h-9 ${
                approvalMode === 'ask'
                  ? 'bg-[#0891B2] text-cx-text'
                  : 'text-cx-text-muted hover:text-cx-text'
              }`}
            >
              <ShieldCheck className="h-4 w-4" />
              <span className="hidden sm:inline">Onay Sor</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeApprovalMode('auto')}
              aria-label="Otomatik"
              className={`flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] font-medium transition-colors duration-150 max-md:h-9 ${
                approvalMode === 'auto'
                  ? 'bg-amber-600 text-white'
                  : 'text-cx-text-muted hover:text-cx-text'
              }`}
            >
              <Zap className="h-4 w-4" />
              <span className="hidden sm:inline">Otomatik</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
});
