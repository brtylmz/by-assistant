import type { ChatMessage, ToolCallTrace } from '@by-assistant/shared';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  HelpCircle,
  Network,
  PencilLine,
  RotateCcw,
  User,
  Wrench,
} from 'lucide-react';
import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { summarizeToolCall } from '../workflowMap.js';
import { ApprovalCard } from './ApprovalCard.js';
import { ToolCallCard } from './ToolCallCard.js';

interface MessageBubbleProps {
  message: ChatMessage;
  isStreaming?: boolean;
  pendingApproval?: {
    approvalId: string;
    toolCall: ToolCallTrace;
  } | null;
  canRegenerate?: boolean;
  onApprovalDecision?: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
  onSelectAskOption?: (answer: string) => void;
  onOpenMap?: () => void;
  onReusePrompt?: (text: string) => void;
  onRegenerate?: () => void;
}

function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const text = String(children ?? '').replace(/\n$/, '');

  const copy = async () => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/75 px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono lowercase">{className?.replace('language-', '') || 'text'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Kopyalandı' : 'Kopyala'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-slate-200">
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function MessageBubble({
  message,
  isStreaming,
  pendingApproval,
  canRegenerate = false,
  onApprovalDecision,
  onSelectAskOption,
  onOpenMap,
  onReusePrompt,
  onRegenerate,
}: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const [copiedMsg, setCopiedMsg] = useState(false);
  const toolCalls = message.toolCalls ?? [];
  const defaultToolsOpen = Boolean(isStreaming) || toolCalls.length <= 3;
  const [toolsExpanded, setToolsExpanded] = useState<boolean>(defaultToolsOpen);

  const timeLabel = formatMessageTime(message.createdAt);

  const handleCopyMessage = async () => {
    await navigator.clipboard.writeText(message.content).catch(() => {});
    setCopiedMsg(true);
    setTimeout(() => setCopiedMsg(false), 1500);
  };

  if (isUser) {
    return (
      <div className="group flex justify-end gap-3">
        <div className="flex max-w-2xl flex-col items-end gap-1">
          <div className="whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-cyan-600/20 px-4 py-3 text-sm leading-relaxed text-slate-100 ring-1 ring-cyan-500/30">
            {message.content}
          </div>
          <div className="flex items-center gap-1.5 px-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            {timeLabel && <span className="text-[10px] text-slate-500">{timeLabel}</span>}
            {onReusePrompt && (
              <button
                type="button"
                title="Düzenle / Tekrar kullan"
                onClick={() => onReusePrompt(message.content)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <PencilLine className="h-3 w-3" />
                Düzenle
              </button>
            )}
            <button
              type="button"
              title="Mesajı kopyala"
              onClick={handleCopyMessage}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              {copiedMsg ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedMsg ? 'Kopyalandı' : 'Kopyala'}
            </button>
          </div>
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-300">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }

  const runningTool = toolCalls.find((tc) => tc.status === 'running') ?? null;
  const totalDurationMs = toolCalls.reduce((sum, tc) => sum + (tc.durationMs ?? 0), 0);
  const effectiveToolsExpanded = isStreaming ? true : toolsExpanded;
  const durationLabel =
    totalDurationMs > 0
      ? totalDurationMs < 1000
        ? `${totalDurationMs}ms`
        : `${(totalDurationMs / 1000).toFixed(1)}s`
      : '';

  return (
    <div className="group flex items-start gap-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
        <Bot className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        {toolCalls.length > 0 && (
          <div className="space-y-1.5">
            {toolCalls.length >= 2 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5 text-[11px] text-slate-300">
                <button
                  type="button"
                  onClick={() => setToolsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 font-medium transition hover:text-white"
                >
                  {effectiveToolsExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  )}
                  <Wrench className="h-3 w-3 text-emerald-400" />
                  <span>{toolCalls.length} araç çalıştırıldı</span>
                  {durationLabel && (
                    <span className="font-mono text-[10px] text-slate-500">· {durationLabel}</span>
                  )}
                </button>
                {onOpenMap && (
                  <button
                    type="button"
                    onClick={onOpenMap}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                  >
                    <Network className="h-3 w-3" />
                    Haritada Gör
                  </button>
                )}
              </div>
            ) : null}

            {effectiveToolsExpanded && (
              <div className="space-y-1.5">
                {toolCalls.map((tc) => (
                  <ToolCallCard key={tc.id} toolCall={tc} />
                ))}
              </div>
            )}
          </div>
        )}

        {pendingApproval && onApprovalDecision && (
          <ApprovalCard
            approvalId={pendingApproval.approvalId}
            toolCall={pendingApproval.toolCall}
            onDecision={onApprovalDecision}
          />
        )}

        {(message.content || isStreaming) && (
          <div className="rounded-2xl rounded-tl-sm border border-slate-800/80 bg-slate-900/60 px-4 py-3.5 text-sm text-slate-200">
            {message.content ? (
              <div className="markdown-body">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a({ href, children, ...props }) {
                      return (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          {...props}
                        >
                          {children}
                        </a>
                      );
                    },
                    table({ children, ...props }) {
                      return (
                        <div className="my-3 overflow-x-auto rounded-lg border border-slate-800/90">
                          <table {...props}>{children}</table>
                        </div>
                      );
                    },
                    pre({ children }) {
                      if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
                        return (
                          <CodeBlock className={children.props.className}>
                            {children.props.children}
                          </CodeBlock>
                        );
                      }
                      return <CodeBlock>{children}</CodeBlock>;
                    },
                  }}
                >
                  {message.content}
                </ReactMarkdown>
                {isStreaming && (
                  <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-cyan-400 align-middle" />
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span
                  className={`inline-block h-2 w-2 animate-pulse rounded-full ${
                    runningTool ? 'bg-emerald-400' : 'bg-cyan-400'
                  }`}
                />
                <span className={runningTool ? 'text-emerald-300' : 'text-slate-400'}>
                  {runningTool
                    ? `${runningTool.serverLabel} · ${summarizeToolCall(runningTool)}`
                    : 'Düşünüyor ve araçları hazırlıyor...'}
                </span>
              </div>
            )}
          </div>
        )}

        {message.askUser && (
          <div className="rounded-xl border border-cyan-500/35 bg-cyan-950/20 p-3.5">
            <div className="flex items-start gap-2.5">
              <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
              <div className="flex-1 space-y-2">
                <div className="text-xs font-semibold text-cyan-200">
                  Asistanın Sorusu
                </div>
                <div className="text-sm text-slate-100">{message.askUser.question}</div>
                {message.askUser.context && (
                  <div className="text-xs text-slate-400">{message.askUser.context}</div>
                )}
                {message.askUser.options && message.askUser.options.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {message.askUser.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => onSelectAskOption?.(opt)}
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {!isStreaming && message.content && (
          <div className="flex flex-wrap items-center gap-1.5 px-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            {timeLabel && <span className="text-[10px] text-slate-500">{timeLabel}</span>}
            <button
              type="button"
              onClick={handleCopyMessage}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              {copiedMsg ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedMsg ? 'Kopyalandı' : 'Kopyala'}
            </button>
            {canRegenerate && onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <RotateCcw className="h-3 w-3" />
                Tekrar Üret
              </button>
            )}
            {onOpenMap && toolCalls.length > 0 && (
              <button
                type="button"
                onClick={onOpenMap}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-emerald-300/90 transition hover:bg-emerald-500/15 hover:text-emerald-200"
              >
                <Network className="h-3 w-3" />
                Haritada Gör
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
