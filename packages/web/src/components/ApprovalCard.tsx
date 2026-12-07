import type { ToolCallTrace } from '@by-assistant/shared';
import { Check, ShieldAlert, X, Zap } from 'lucide-react';
import { useState } from 'react';

interface ApprovalCardProps {
  approvalId: string;
  toolCall: ToolCallTrace;
  onDecision: (
    approvalId: string,
    decision: 'approve' | 'reject',
    reason?: string,
    switchToAuto?: boolean,
  ) => Promise<void>;
}

export function ApprovalCard({ approvalId, toolCall, onDecision }: ApprovalCardProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isCopilotPermission =
    toolCall.serverId === 'copilot' && toolCall.toolName === 'approve_copilot_permissions';

  const handle = async (decision: 'approve' | 'reject', switchToAuto = false) => {
    setSubmitting(true);
    try {
      await onDecision(
        approvalId,
        decision,
        decision === 'reject' && reason.trim() ? reason.trim() : undefined,
        switchToAuto,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3.5 shadow-sm">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <div>
            <div className="text-xs font-semibold text-amber-200">
              {isCopilotPermission
                ? 'Copilot CLI İzin Onayı Bekleniyor'
                : 'Yazma İşlemi Onayı Bekleniyor'}
            </div>
            {isCopilotPermission ? (
              <div className="mt-0.5 text-xs text-slate-300">
                GitHub Copilot CLI bu işlemi tamamlamak için araç, dosya yolu ve URL erişim izni
                istiyor. <strong className="text-emerald-300">Onayla</strong> bu yanıt için izin
                verip işlemi yeniden çalıştırır;{' '}
                <strong className="text-amber-300">Otomatik Moda Geç &amp; Onayla</strong> bundan
                sonra sormadan onaylar.
              </div>
            ) : (
              <div className="mt-0.5 text-xs text-slate-300">
                <span className="font-semibold text-cyan-300">{toolCall.serverLabel}</span>{' '}
                üzerinde{' '}
                <code className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-amber-300">
                  {toolCall.toolName}
                </code>{' '}
                aracı çalıştırılmak isteniyor:
              </div>
            )}
          </div>

          <pre className="max-h-48 overflow-auto rounded-lg border border-slate-800 bg-slate-950/90 p-2.5 font-mono text-[11px] text-slate-200">
            {JSON.stringify(toolCall.args, null, 2)}
          </pre>

          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reddetme nedeni veya yönlendirme notu (opsiyonel)..."
            className="w-full rounded-lg border border-slate-700 bg-slate-900/90 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handle('approve', false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Onayla
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => handle('approve', true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-amber-500 disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" />
              Otomatik Moda Geç & Onayla
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => handle('reject', false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              Reddet
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
