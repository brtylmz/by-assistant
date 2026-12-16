import type { ApprovalMode, ModelOption } from '@by-assistant/shared';
import { AlertTriangle, Cpu, LayoutGrid, Maximize2, ShieldCheck, Sparkles, Zap } from 'lucide-react';

interface HeaderBarProps {
  modelOptions: ModelOption[];
  activeModel: string;
  litellmConfigured: boolean;
  copilotAvailable: boolean;
  approvalMode: ApprovalMode;
  splitPaneCount?: number;
  onResetSinglePane?: () => void;
  onChangeModel: (model: string) => void;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
}

export function HeaderBar({
  modelOptions,
  activeModel,
  litellmConfigured,
  copilotAvailable,
  approvalMode,
  splitPaneCount = 1,
  onResetSinglePane,
  onChangeModel,
  onChangeApprovalMode,
}: HeaderBarProps) {
  const isCopilotActive = activeModel.toLowerCase().startsWith('copilot:');
  const litellmOpts = modelOptions.filter((m) => m.provider === 'litellm');
  const copilotOpts = modelOptions.filter((m) => m.provider === 'copilot');

  const hasActiveInList = modelOptions.some((m) => m.id === activeModel);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-950/90 px-5 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5">
          {isCopilotActive ? (
            <Sparkles className="h-4 w-4 text-violet-400" />
          ) : (
            <Cpu className="h-4 w-4 text-cyan-400" />
          )}
          <span className="text-xs text-slate-400">Model:</span>
          <select
            value={activeModel}
            onChange={(e) => onChangeModel(e.target.value)}
            className="bg-transparent text-xs font-medium text-slate-100 outline-none"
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
          <div className="flex items-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-xs text-violet-200">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400" />
            <span>
              {copilotAvailable
                ? 'Copilot CLI aktif · Şirket içi MCP erişimi kısıtlı'
                : 'Copilot CLI (`copilot`) PATH içinde bulunamadı'}
            </span>
          </div>
        ) : (
          !litellmConfigured && (
            <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>LiteLLM .env eksik (LITELLM_BASE_URL / LITELLM_API_KEY)</span>
            </div>
          )
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {splitPaneCount > 1 && (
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
        <span className="text-xs text-slate-400">Yazma Onayı:</span>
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
            Onay Sor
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
            Otomatik
          </button>
        </div>
      </div>
      </div>
    </header>
  );
}
