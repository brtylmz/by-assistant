import type { ToolCallTrace } from '@by-assistant/shared';
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  XCircle,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { summarizeToolCall } from '../workflowMap.js';

interface ToolCallCardProps {
  toolCall: ToolCallTrace;
  childToolCalls?: ToolCallTrace[];
}

const SERVER_BADGE_STYLES: Record<string, string> = {
  filesystem: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  jira: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  confluence: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  gitlab: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  concourse: 'bg-lime-500/15 text-lime-300 border-lime-500/30',
  opensearch: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  influxdb: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  terminal: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  outlook: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  browser: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
  desktop: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  copilot: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  assistant: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  subagent: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
};

const STATUS_LEFT_BORDER: Record<ToolCallTrace['status'], string> = {
  running: 'border-l-2 border-l-emerald-400',
  pending_approval: 'border-l-2 border-l-amber-400',
  completed: 'border-l-2 border-l-emerald-500/60',
  rejected: 'border-l-2 border-l-amber-500/60',
  error: 'border-l-2 border-l-rose-500',
};

function formatResultPreview(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
    >
      {copied ? <Check className="h-2.5 w-2.5 text-emerald-400" /> : <Copy className="h-2.5 w-2.5" />}
      {copied ? 'Kopyalandı' : 'Kopyala'}
    </button>
  );
}

export const ToolCallCard = memo(function ToolCallCard({
  toolCall,
  childToolCalls = [],
}: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);
  const isSubagent = toolCall.serverId === 'subagent';

  const serverStyle =
    SERVER_BADGE_STYLES[toolCall.serverId] ??
    'bg-zinc-700/40 text-zinc-300 border-zinc-600/40';
  const summary = useMemo(() => summarizeToolCall(toolCall), [toolCall]);

  const statusIcon = (() => {
    switch (toolCall.status) {
      case 'running':
        return <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />;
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

  const formattedArgs = useMemo(
    () => (expanded ? JSON.stringify(toolCall.args, null, 2) : ''),
    [expanded, toolCall.args],
  );
  const formattedResult = useMemo(
    () => (expanded && toolCall.result ? formatResultPreview(toolCall.result) : ''),
    [expanded, toolCall.result],
  );

  return (
    <div
      className={`overflow-hidden rounded-lg border border-cx-divider bg-cx-surface text-xs transition-colors duration-150 hover:border-cx-border ${STATUS_LEFT_BORDER[toolCall.status]}`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-cx-hover/60"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-cx-text-muted" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-cx-text-muted" />
          )}
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${serverStyle}`}
          >
            {toolCall.serverId}
          </span>
          <code className="shrink-0 font-mono text-[11px] font-medium text-cx-text">
            {isSubagent && toolCall.subagentRole ? toolCall.subagentRole : toolCall.toolName}
          </code>
          {isSubagent && toolCall.actorModel && (
            <span className="hidden shrink-0 rounded bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-200 sm:inline">
              {toolCall.actorModel}
            </span>
          )}
          {isSubagent && childToolCalls.length > 0 && (
            <span className="shrink-0 rounded bg-cx-bg px-1.5 py-0.5 text-[10px] font-medium text-cx-text-muted">
              {childToolCalls.length} araç
            </span>
          )}
          {!isSubagent && (
            <span
              className={`hidden shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium sm:inline ${
                toolCall.risk === 'write'
                  ? 'bg-amber-500/10 text-amber-300'
                  : 'bg-cx-bg text-cx-text-muted'
              }`}
            >
              {toolCall.risk === 'write' ? 'WRITE' : 'READ'}
            </span>
          )}
          {summary && (
            <span className="hidden truncate text-[11px] text-cx-text-secondary md:inline">
              · {summary}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {typeof toolCall.durationMs === 'number' && (
            <span className="font-mono text-[11px] text-cx-text-muted">
              {toolCall.durationMs < 1000
                ? `${toolCall.durationMs}ms`
                : `${(toolCall.durationMs / 1000).toFixed(1)}s`}
            </span>
          )}
          {statusIcon}
        </div>
      </button>

      {isSubagent && !expanded && toolCall.status === 'running' && childToolCalls.length > 0 && (
        <div className="space-y-1 border-t border-cx-divider bg-cx-bg/60 px-3 py-2">
          {childToolCalls.slice(-3).map((child) => (
            <div
              key={child.id}
              className="flex items-center justify-between gap-2 text-[11px] text-cx-text-secondary"
            >
              <span className="truncate">
                <span className="font-mono text-violet-300">{child.serverId}.{child.toolName}</span>{' '}
                · {summarizeToolCall(child)}
              </span>
              {child.status === 'running' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-400" />
              ) : child.status === 'error' ? (
                <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
              ) : (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
              )}
            </div>
          ))}
        </div>
      )}

      {expanded && (
        <div className="space-y-2.5 border-t border-cx-divider bg-cx-bg/85 p-3">
          {isSubagent && childToolCalls.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-violet-300/90">
                Alt Ajan Araç Çağrıları ({childToolCalls.length})
              </div>
              <div className="space-y-1">
                {childToolCalls.map((child) => (
                  <div
                    key={child.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-cx-divider bg-cx-surface/80 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded bg-cx-bg px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                        {child.serverId}
                      </span>
                      <code className="shrink-0 font-mono text-cx-text">{child.toolName}</code>
                      <span className="truncate text-cx-text-muted">{summarizeToolCall(child)}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {typeof child.durationMs === 'number' && (
                        <span className="font-mono text-[10px] text-cx-text-muted">
                          {child.durationMs < 1000
                            ? `${child.durationMs}ms`
                            : `${(child.durationMs / 1000).toFixed(1)}s`}
                        </span>
                      )}
                      {child.status === 'running' ? (
                        <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
                      ) : child.status === 'error' ? (
                        <XCircle className="h-3 w-3 text-rose-400" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-cx-text-muted">
              <span>Parametreler</span>
              <CopyButton text={formattedArgs} />
            </div>
            <pre className="max-h-48 overflow-auto rounded-lg border border-cx-divider bg-cx-surface/80 p-2.5 font-mono text-[11px] text-cx-text">
              {formattedArgs}
            </pre>
          </div>

          {toolCall.result && (
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-emerald-400/80">
                <span>Çıktı</span>
                <CopyButton text={formattedResult} />
              </div>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-cx-divider bg-cx-surface/80 p-2.5 font-mono text-[11px] text-cx-text">
                {formattedResult}
              </pre>
            </div>
          )}

          {toolCall.error && (
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                <span>Hata / Reddetme</span>
                <CopyButton text={toolCall.error} />
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-rose-500/20 bg-rose-950/30 p-2.5 font-mono text-[11px] text-rose-300">
                {toolCall.error}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
