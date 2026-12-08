import type { ToolCallTrace } from '@by-assistant/shared';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';

interface ToolCallCardProps {
  toolCall: ToolCallTrace;
}

const SERVER_BADGE_STYLES: Record<string, string> = {
  filesystem: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  jira: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  confluence: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  gitlab: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  concourse: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
  opensearch: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  influxdb: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  terminal: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  outlook: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  browser: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
  desktop: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  copilot: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  assistant: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
};

function formatResultPreview(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function ToolCallCard({ toolCall }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);

  const serverStyle =
    SERVER_BADGE_STYLES[toolCall.serverId] ??
    'bg-slate-700/40 text-slate-300 border-slate-600/40';

  const statusIcon = (() => {
    switch (toolCall.status) {
      case 'running':
        return <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />;
      case 'pending_approval':
        return <Clock className="h-3.5 w-3.5 text-amber-400" />;
      case 'completed':
        return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
      case 'rejected':
        return <Ban className="h-3.5 w-3.5 text-amber-400" />;
      case 'error':
        return <XCircle className="h-3.5 w-3.5 text-rose-400" />;
    }
  })();

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/80 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-slate-800/50"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          )}
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${serverStyle}`}
          >
            {toolCall.serverId}
          </span>
          <code className="truncate font-mono text-xs font-medium text-slate-200">
            {toolCall.toolName}
          </code>
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
              toolCall.risk === 'write'
                ? 'bg-amber-500/10 text-amber-300'
                : 'bg-slate-800 text-slate-400'
            }`}
          >
            {toolCall.risk === 'write' ? 'WRITE' : 'READ'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {typeof toolCall.durationMs === 'number' && (
            <span className="font-mono text-[11px] text-slate-500">
              {toolCall.durationMs}ms
            </span>
          )}
          {statusIcon}
        </div>
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-slate-800/80 bg-slate-950/60 p-3">
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Parametreler
            </div>
            <pre className="max-h-48 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-300">
              {JSON.stringify(toolCall.args, null, 2)}
            </pre>
          </div>

          {toolCall.result && (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-500/80">
                Çıktı
              </div>
              <pre className="max-h-72 overflow-auto rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-words">
                {formatResultPreview(toolCall.result)}
              </pre>
            </div>
          )}

          {toolCall.error && (
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                Hata / Reddetme
              </div>
              <pre className="max-h-48 overflow-auto rounded border border-rose-500/20 bg-rose-950/30 p-2 font-mono text-[11px] text-rose-300 whitespace-pre-wrap break-words">
                {toolCall.error}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
