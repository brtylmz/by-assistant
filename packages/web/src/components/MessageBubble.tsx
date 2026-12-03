import type { ChatMessage, ToolCallTrace } from '@by-assistant/shared';
import { Bot, Check, Copy, HelpCircle, User } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ApprovalCard } from './ApprovalCard.js';
import { ToolCallCard } from './ToolCallCard.js';

interface MessageBubbleProps {
  message: ChatMessage;
  isStreaming?: boolean;
  pendingApproval?: {
    approvalId: string;
    toolCall: ToolCallTrace;
  } | null;
  onApprovalDecision?: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
  onSelectAskOption?: (answer: string) => void;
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
    <div className="group relative my-2.5 overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-3 py-1 text-[11px] text-slate-400">
        <span>{className?.replace('language-', '') || 'code'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Kopyalandı' : 'Kopyala'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function MessageBubble({
  message,
  isStreaming,
  pendingApproval,
  onApprovalDecision,
  onSelectAskOption,
}: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <div className="flex justify-end gap-3">
        <div className="max-w-2xl rounded-2xl rounded-tr-sm bg-cyan-600/20 px-4 py-3 text-sm text-slate-100 ring-1 ring-cyan-500/30 whitespace-pre-wrap">
          {message.content}
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-300">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
        <Bot className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1 space-y-2.5">
        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="space-y-1.5">
            {message.toolCalls.map((tc) => (
              <ToolCallCard key={tc.id} toolCall={tc} />
            ))}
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
          <div className="rounded-2xl rounded-tl-sm border border-slate-800/80 bg-slate-900/60 px-4 py-3 text-sm text-slate-200">
            {message.content ? (
              <div className="markdown-body">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    pre({ children }) {
                      return <>{children}</>;
                    },
                    code({ className, children, ...props }) {
                      const isBlock = Boolean(className) || String(children).includes('\n');
                      if (isBlock) {
                        return <CodeBlock className={className}>{children}</CodeBlock>;
                      }
                      return (
                        <code className={className} {...props}>
                          {children}
                        </code>
                      );
                    },
                  }}
                >
                  {message.content}
                </ReactMarkdown>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
                Düşünüyor ve araçları hazırlıyor...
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
      </div>
    </div>
  );
}
