import type { ChatMessage, ToolCallTrace } from '@by-assistant/shared';
import {
  Brain,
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
import { isValidElement, memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { summarizeToolCall } from '../workflowMap.js';
import { ApprovalCard } from './ApprovalCard.js';
import { CortexLogo } from './CortexLogo.js';
import { ToolCallCard } from './ToolCallCard.js';

interface MessageBubbleProps {
  message: ChatMessage;
  messageIndex?: number;
  isStreaming?: boolean;
  pendingApproval?: {
    approvalId: string;
    toolCall: ToolCallTrace;
  } | null;
  canEdit?: boolean;
  canRegenerate?: boolean;
  regeneratePrompt?: string;
  onApprovalDecision?: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
  onSelectAskOption?: (answer: string) => void;
  onOpenMap?: () => void;
  onEditMessage?: (messageId: string, messageIndex: number, newText: string) => void;
  onRegenerate?: (prompt: string) => void;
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
    <div className="group my-3.5 overflow-hidden rounded-[12px] border border-cx-border bg-[#0D0D0F]">
      <div className="flex items-center justify-between border-b border-cx-divider bg-cx-surface px-3.5 py-2 text-[12px] text-cx-text-muted">
        <span className="font-mono lowercase">{className?.replace('language-', '') || 'text'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-cx-success" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Kopyalandı' : 'Kopyala'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[14px] leading-[1.6] text-cx-text">
        <code>{text}</code>
      </pre>
    </div>
  );
}

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  a({ href, children, ...props }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    );
  },
  table({ children, ...props }) {
    return (
      <div className="my-4 overflow-x-auto rounded-[10px] border border-cx-border bg-cx-surface/40">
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
};

export const MessageBubble = memo(function MessageBubble({
  message,
  messageIndex,
  isStreaming,
  pendingApproval,
  canEdit = false,
  canRegenerate = false,
  regeneratePrompt,
  onApprovalDecision,
  onSelectAskOption,
  onOpenMap,
  onEditMessage,
  onRegenerate,
}: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toolCalls = message.toolCalls ?? [];
  const defaultToolsOpen = Boolean(isStreaming) || toolCalls.length <= 3;
  const [toolsExpanded, setToolsExpanded] = useState<boolean>(defaultToolsOpen);
  const [thinkingManualToggle, setThinkingManualToggle] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    if (!isEditing) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [isEditing]);

  useLayoutEffect(() => {
    if (!isEditing) return;
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(240, Math.max(44, el.scrollHeight))}px`;
  }, [isEditing, editDraft]);

  const timeLabel = formatMessageTime(message.createdAt);

  const handleCopyMessage = async () => {
    await navigator.clipboard.writeText(message.content).catch(() => {});
    setCopiedMsg(true);
    setTimeout(() => setCopiedMsg(false), 1500);
  };

  const handleStartEdit = () => {
    setEditDraft(message.content);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditDraft(message.content);
  };

  const handleSubmitEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed || !canEdit || typeof messageIndex !== 'number' || !onEditMessage) return;
    setIsEditing(false);
    onEditMessage(message.id, messageIndex, trimmed);
  };

  if (isUser) {
    if (isEditing) {
      return (
        <div className="flex justify-end gap-3">
          <div className="max-w-[88%] flex-1 rounded-[16px] border border-cx-accent/55 bg-cx-composer p-3.5 @md:max-w-[78%]">
            <textarea
              ref={editTextareaRef}
              rows={2}
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  handleCancelEdit();
                }
              }}
              aria-label="Mesajı düzenle"
              className="max-h-[240px] w-full resize-none overflow-y-auto bg-transparent text-[15px] leading-[1.6] text-cx-text outline-none placeholder-cx-text-muted"
            />
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-cx-divider pt-2.5">
              <span className="text-[11px] text-cx-text-muted">Enter gönder · Esc iptal</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="rounded-lg border border-cx-border bg-cx-surface px-3 py-1.5 text-[12px] font-medium text-cx-text-secondary transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
                >
                  İptal
                </button>
                <button
                  type="button"
                  disabled={!editDraft.trim() || !canEdit}
                  onClick={handleSubmitEdit}
                  className="rounded-lg bg-cx-accent px-3 py-1.5 text-[12px] font-medium text-[#141416] transition-colors duration-150 hover:bg-cx-accent-hover disabled:cursor-not-allowed disabled:bg-cx-hover disabled:text-cx-text-muted disabled:opacity-65"
                >
                  Kaydet &amp; Gönder
                </button>
              </div>
            </div>
          </div>
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cx-divider bg-cx-surface text-cx-text-secondary">
            <User className="h-4 w-4" />
          </div>
        </div>
      );
    }

    return (
      <div className="group flex justify-end gap-3">
        <div className="flex max-w-[85%] flex-col items-end gap-1.5 @md:max-w-[75%]">
          <div className="whitespace-pre-wrap break-words rounded-[18px] rounded-tr-[4px] border border-cx-border bg-cx-active px-4 py-3 text-[16px] leading-[1.65] text-cx-text">
            {message.content}
          </div>
          <div className="flex items-center gap-1.5 px-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            {timeLabel && <span className="text-[11px] text-cx-text-muted">{timeLabel}</span>}
            {canEdit && typeof messageIndex === 'number' && onEditMessage && (
              <button
                type="button"
                title="Mesajı yerinde düzenle ve tekrar gönder"
                onClick={handleStartEdit}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
              >
                <PencilLine className="h-3 w-3" />
                Düzenle
              </button>
            )}
            <button
              type="button"
              title="Mesajı kopyala"
              onClick={handleCopyMessage}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
            >
              {copiedMsg ? (
                <Check className="h-3 w-3 text-cx-success" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedMsg ? 'Kopyalandı' : 'Kopyala'}
            </button>
          </div>
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cx-divider bg-cx-surface text-cx-text-secondary">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }

  const runningTool = toolCalls.find((tc) => tc.status === 'running') ?? null;
  const topLevelToolCalls = toolCalls.filter((tc) => !tc.parentToolCallId);
  const childCallsByParent = new Map<string, ToolCallTrace[]>();
  for (const tc of toolCalls) {
    if (!tc.parentToolCallId) continue;
    const list = childCallsByParent.get(tc.parentToolCallId) ?? [];
    list.push(tc);
    childCallsByParent.set(tc.parentToolCallId, list);
  }
  const thinkingText = (message.thinking ?? '').trim();
  const isActivelyThinking = Boolean(
    isStreaming && !message.content && thinkingText && !runningTool,
  );
  const thinkingOpen =
    thinkingManualToggle !== null
      ? thinkingManualToggle
      : Boolean(isStreaming && !message.content);
  const thinkingDurationLabel =
    typeof message.thinkingDurationMs === 'number' && message.thinkingDurationMs >= 100
      ? message.thinkingDurationMs < 1000
        ? `${message.thinkingDurationMs} ms`
        : `${(message.thinkingDurationMs / 1000).toFixed(1)} sn`
      : '';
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
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cx-border bg-cx-surface text-cx-accent">
        <CortexLogo className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-2.5">
        {thinkingText && (
          <div className="overflow-hidden rounded-xl border border-cx-divider bg-cx-surface/70">
            <button
              type="button"
              onClick={() => setThinkingManualToggle(!thinkingOpen)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] transition-colors duration-150 hover:bg-cx-hover/60"
            >
              <span className="flex min-w-0 items-center gap-2">
                {thinkingOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-cx-text-muted" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-cx-text-muted" />
                )}
                <Brain
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActivelyThinking ? 'text-cx-accent' : 'text-cx-text-muted'
                  }`}
                />
                {isActivelyThinking ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-cx-text">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cx-accent" />
                    Düşünüyor...
                  </span>
                ) : (
                  <span className="truncate font-medium text-cx-text-secondary">
                    {toolCalls.length > 0 ? 'Düşünme ve ara adımlar' : 'Düşünme süreci'}
                  </span>
                )}
                {!isActivelyThinking && thinkingDurationLabel && (
                  <span className="shrink-0 font-mono text-[11px] text-cx-text-muted">
                    · {thinkingDurationLabel}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-[11px] text-cx-text-muted">
                {thinkingOpen ? 'Gizle' : 'Göster'}
              </span>
            </button>
            {thinkingOpen && (
              <div className="border-t border-cx-divider px-3.5 py-3">
                <div
                  className={`border-l-2 border-cx-border pl-3 text-[13.5px] leading-[1.6] text-cx-text-secondary whitespace-pre-wrap break-words ${
                    isStreaming ? 'max-h-72 overflow-y-auto' : ''
                  }`}
                >
                  {thinkingText}
                </div>
              </div>
            )}
          </div>
        )}

        {toolCalls.length > 0 && (
          <div className="space-y-1.5">
            {toolCalls.length >= 2 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cx-divider bg-cx-surface/80 px-2.5 py-1.5 text-[12px] text-cx-text-secondary">
                <button
                  type="button"
                  onClick={() => setToolsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 font-medium transition-colors duration-150 hover:text-cx-text"
                >
                  {effectiveToolsExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-cx-text-muted" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-cx-text-muted" />
                  )}
                  <Wrench className="h-3.5 w-3.5 text-cx-success" />
                  <span>{toolCalls.length} araç çalıştırıldı</span>
                  {durationLabel && (
                    <span className="font-mono text-[11px] text-cx-text-muted">· {durationLabel}</span>
                  )}
                </button>
                {onOpenMap && (
                  <button
                    type="button"
                    onClick={onOpenMap}
                    className="inline-flex items-center gap-1 rounded-md border border-cx-success/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-cx-success transition-colors duration-150 hover:bg-emerald-500/20"
                  >
                    <Network className="h-3 w-3" />
                    Haritada Gör
                  </button>
                )}
              </div>
            ) : null}

            {effectiveToolsExpanded && (
              <div className="space-y-1.5">
                {topLevelToolCalls.map((tc) => (
                  <ToolCallCard
                    key={tc.id}
                    toolCall={tc}
                    childToolCalls={childCallsByParent.get(tc.id)}
                  />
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

        {(message.content || (isStreaming && (runningTool || !thinkingText))) && (
          <div className="min-h-[28px] py-0.5 text-[16px] leading-[1.7] text-cx-text">
            {message.content ? (
              <div className="markdown-body">
                <ReactMarkdown
                  remarkPlugins={REMARK_PLUGINS}
                  components={MARKDOWN_COMPONENTS}
                >
                  {message.content}
                </ReactMarkdown>
                {isStreaming && (
                  <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-cx-accent align-middle" />
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-[14px] text-cx-text-secondary">
                <span
                  className={`inline-block h-2 w-2 animate-pulse rounded-full ${
                    runningTool ? 'bg-cx-success' : 'bg-cx-accent'
                  }`}
                />
                <span className={runningTool ? 'text-cx-success' : 'text-cx-text-secondary'}>
                  {runningTool
                    ? `${runningTool.serverLabel} · ${summarizeToolCall(runningTool)}`
                    : 'Düşünüyor ve araçları hazırlıyor...'}
                </span>
              </div>
            )}
          </div>
        )}

        {message.askUser && (
          <div className="rounded-[12px] border border-cx-accent/30 bg-cx-surface p-4">
            <div className="flex items-start gap-2.5">
              <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-cx-accent" />
              <div className="flex-1 space-y-2">
                <div className="text-[12px] font-semibold text-cx-accent">
                  Asistanın Sorusu
                </div>
                <div className="text-[15px] leading-relaxed text-cx-text">
                  {message.askUser.question}
                </div>
                {message.askUser.context && (
                  <div className="text-[13px] text-cx-text-secondary">{message.askUser.context}</div>
                )}
                {message.askUser.options && message.askUser.options.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {message.askUser.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => onSelectAskOption?.(opt)}
                        className="rounded-lg border border-cx-accent/35 bg-cx-active px-3 py-1.5 text-[13px] font-medium text-cx-accent transition-colors duration-150 hover:bg-cx-hover"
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
          <div className="flex flex-wrap items-center gap-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            {timeLabel && <span className="text-[11px] text-cx-text-muted">{timeLabel}</span>}
            <button
              type="button"
              onClick={handleCopyMessage}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
            >
              {copiedMsg ? (
                <Check className="h-3 w-3 text-cx-success" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedMsg ? 'Kopyalandı' : 'Kopyala'}
            </button>
            {canRegenerate && regeneratePrompt && onRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(regeneratePrompt)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-cx-text-muted transition-colors duration-150 hover:bg-cx-hover hover:text-cx-text"
              >
                <RotateCcw className="h-3 w-3" />
                Tekrar Üret
              </button>
            )}
            {onOpenMap && toolCalls.length > 0 && (
              <button
                type="button"
                onClick={onOpenMap}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-cx-success/90 transition-colors duration-150 hover:bg-emerald-500/15 hover:text-cx-success"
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
});
