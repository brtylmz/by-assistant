import type { ChatMessage, ToolCallTrace } from '@by-assistant/shared';
import { Send, Sparkles, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MessageBubble } from './MessageBubble.js';

interface ChatViewProps {
  conversationId: string | null;
  messages: ChatMessage[];
  streamingMessage: ChatMessage | null;
  pendingApproval: { approvalId: string; toolCall: ToolCallTrace } | null;
  isBusy: boolean;
  errorBanner: string | null;
  onSendMessage: (text: string) => void;
  onStopRun: () => void;
  onApprovalDecision: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
}

const STARTER_PROMPTS = [
  {
    title: 'Takım Jira Ticketlarını Özetle',
    prompt:
      'API Gateway takım filtresindeki açık Jira ticketlarını getir, öncelik ve duruma göre özetle.',
  },
  {
    title: 'Bana Atanmış İşler',
    prompt: 'Jira üzerinde bana atanmış açık kartları listele ve kısaca özetle.',
  },
  {
    title: 'OpenSearch 5xx Analizi',
    prompt:
      'OpenSearch üzerinde son 1 saatteki API Gateway 5xx hatalarını index mappingine bakarak analiz et.',
  },
  {
    title: 'InfluxDB Metriklerini Keşfet',
    prompt: 'InfluxDB v1 üzerindeki mevcut measurementları ve temel şemayı listele.',
  },
];

export function ChatView({
  conversationId,
  messages,
  streamingMessage,
  pendingApproval,
  isBusy,
  errorBanner,
  onSendMessage,
  onStopRun,
  onApprovalDecision,
}: ChatViewProps) {
  const [draftsByConv, setDraftsByConv] = useState<Record<string, string>>({});
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const draftKey = conversationId ?? '__new__';
  const input = draftsByConv[draftKey] ?? '';

  const setInput = (next: string) => {
    setDraftsByConv((prev) => ({ ...prev, [draftKey]: next }));
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingMessage, pendingApproval]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setDraftsByConv((prev) => ({ ...prev, [draftKey]: '' }));
    onSendMessage(trimmed);
  };

  const isEmpty = messages.length === 0 && !streamingMessage;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-4xl space-y-6">
          {isEmpty ? (
            <div className="py-12">
              <div className="mb-8 text-center">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h2 className="text-lg font-semibold text-slate-100">
                  On-Premise API Gateway Asistanına Hoş Geldin
                </h2>
                <p className="mx-auto mt-1.5 max-w-xl text-sm text-slate-400">
                  Jira, Confluence, GitLab, Concourse CI/CD, lokal dosyalar, OpenSearch ve
                  InfluxDB v1 üzerinde MCP araçlarıyla analiz yapabilir; kod klonlayıp
                  düzenleyebilirim.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => onSendMessage(item.prompt)}
                    className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-left transition hover:border-cyan-500/40 hover:bg-slate-900"
                  >
                    <div className="text-sm font-medium text-slate-100">{item.title}</div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-400">
                      {item.prompt}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  onSelectAskOption={(ans) => {
                    if (!isBusy) onSendMessage(ans);
                  }}
                />
              ))}

              {streamingMessage && (
                <MessageBubble
                  message={streamingMessage}
                  isStreaming
                  pendingApproval={pendingApproval}
                  onApprovalDecision={onApprovalDecision}
                  onSelectAskOption={(ans) => {
                    if (!isBusy) onSendMessage(ans);
                  }}
                />
              )}
            </>
          )}

          {errorBanner && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-3 text-xs text-rose-300">
              {errorBanner}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      <div className="border-t border-slate-800/80 bg-slate-950/95 px-4 py-3 sm:px-8">
        <div className="mx-auto max-w-4xl">
          <div className="flex items-end gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2 focus-within:border-cyan-500/60">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder="Görev verin (örn: APIGW takım ticketlarını getir, şu repoyu clone al, OpenSearch loglarını incele...)"
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-slate-100 placeholder-slate-500 outline-none"
            />
            {isBusy ? (
              <button
                type="button"
                onClick={onStopRun}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 text-xs font-medium text-white transition hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Durdur
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={submit}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                Gönder
              </button>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
            <span>Enter ile gönder · Shift+Enter yeni satır</span>
            <span>Tüm araç çağrıları mesaj içinde canlı olarak listelenir</span>
          </div>
        </div>
      </div>
    </div>
  );
}
