export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
  switchToAuto?: boolean;
}

interface PendingApproval {
  runId: string;
  resolve: (decision: ApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ApprovalManager {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly timeoutMs: number;

  constructor(timeoutMs = 15 * 60_000) {
    this.timeoutMs = timeoutMs;
  }

  requestApproval(runId: string, approvalId: string): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(approvalId);
        resolve({
          approved: false,
          reason: 'Onay süresi doldu.',
        });
      }, this.timeoutMs);

      this.pending.set(approvalId, { runId, resolve, timer });
    });
  }

  resolveApproval(
    runId: string,
    approvalId: string,
    decision: ApprovalDecision,
  ): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry || entry.runId !== runId) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pending.delete(approvalId);
    entry.resolve(decision);
    return true;
  }

  cancelRunApprovals(runId: string, reason = 'Çalışma iptal edildi.'): void {
    for (const [approvalId, entry] of this.pending.entries()) {
      if (entry.runId === runId) {
        clearTimeout(entry.timer);
        this.pending.delete(approvalId);
        entry.resolve({ approved: false, reason });
      }
    }
  }
}
