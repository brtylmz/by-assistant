import { Router } from 'express';
import { z } from 'zod';
import type { ChatStreamEvent } from '@by-assistant/shared';
import type { ApprovalManager } from '../agent/approvalManager.js';
import type { AgentOrchestrator } from '../agent/orchestrator.js';
import type { DataStore } from '../store/dataStore.js';

const CreateConvSchema = z.object({
  title: z.string().optional(),
});

const ChatRequestSchema = z.object({
  conversationId: z.string().min(1),
  message: z.string().min(1),
  model: z.string().optional(),
  editFromMessageId: z.string().min(1).optional(),
  editFromIndex: z.number().int().nonnegative().optional(),
});

const ApprovalSchema = z.object({
  approvalId: z.string().min(1),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().optional(),
  switchToAuto: z.boolean().optional(),
});

export function createChatRouter(
  dataStore: DataStore,
  orchestrator: AgentOrchestrator,
  approvalManager: ApprovalManager,
): Router {
  const router = Router();

  router.get('/conversations', (_req, res) => {
    res.json({ conversations: dataStore.listConversations() });
  });

  router.post('/conversations', async (req, res) => {
    const parsed = CreateConvSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const conversation = await dataStore.createConversation(parsed.data.title);
    res.status(201).json({ conversation });
  });

  router.get('/conversations/:id', (req, res) => {
    const conv = dataStore.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Sohbet bulunamadı.' });
      return;
    }
    res.json({ conversation: conv });
  });

  router.delete('/conversations/:id', async (req, res) => {
    const deleted = await dataStore.deleteConversation(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Sohbet bulunamadı.' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/chat', async (req, res) => {
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    req.setTimeout(0);
    res.setTimeout(0);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.socket?.setNoDelay(true);
    res.flushHeaders?.();

    let activeRunId: string | null = null;
    let clientClosed = false;

    // IMPORTANT: Listen on `res` (not `req`). In Node 16+, `req` emits 'close'
    // immediately after express.json() finishes reading the POST body.
    res.on('close', () => {
      if (!res.writableFinished) {
        clientClosed = true;
        if (activeRunId) {
          console.log(`[chat] İstemci bağlantıyı kapattı, çalışma iptal ediliyor: ${activeRunId}`);
          orchestrator.cancelRun(activeRunId);
        }
      }
    });

    const heartbeat = setInterval(() => {
      if (!clientClosed && !res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15_000);

    const emit = (event: ChatStreamEvent) => {
      if (event.type === 'run_started') {
        activeRunId = event.runId;
      }
      if (clientClosed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await orchestrator.runChatTurn({
        conversationId: parsed.data.conversationId,
        userMessage: parsed.data.message,
        model: parsed.data.model,
        editFromMessageId: parsed.data.editFromMessageId,
        editFromIndex: parsed.data.editFromIndex,
        emit,
      });
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  router.post('/chat/:runId/approve', (req, res) => {
    const parsed = ApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const ok = approvalManager.resolveApproval(
      req.params.runId,
      parsed.data.approvalId,
      {
        approved: parsed.data.decision === 'approve',
        reason: parsed.data.reason,
        switchToAuto: parsed.data.switchToAuto,
      },
    );

    if (!ok) {
      res.status(404).json({ error: 'Bekleyen onay isteği bulunamadı veya süresi doldu.' });
      return;
    }

    res.json({ ok: true });
  });

  router.post('/chat/:runId/cancel', (req, res) => {
    const cancelled = orchestrator.cancelRun(req.params.runId);
    res.json({ ok: cancelled });
  });

  return router;
}
