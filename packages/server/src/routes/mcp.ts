import { Router } from 'express';
import { z } from 'zod';
import { parseModelSelection } from '../env.js';
import type { McpManager } from '../mcp/manager.js';
import type { DataStore } from '../store/dataStore.js';

const ToggleSchema = z.object({
  enabled: z.boolean(),
});

const CopilotAccessSchema = z.object({
  allowed: z.boolean(),
});

export function createMcpRouter(
  mcpManager: McpManager,
  dataStore: DataStore,
): Router {
  const router = Router();

  const buildStatusContext = () => {
    const { provider } = parseModelSelection(dataStore.getSettings().activeModel);
    const allIds = mcpManager.getServersInfo().map((s) => s.id);
    const copilotAllowedIds = new Set(dataStore.getCopilotAllowedMcps(allIds));
    return { activeProvider: provider, copilotAllowedIds };
  };

  router.get('/mcp/servers', (_req, res) => {
    const ctx = buildStatusContext();
    res.json({
      activeProvider: ctx.activeProvider,
      servers: mcpManager.getServersInfo(ctx),
    });
  });

  router.put('/mcp/servers/toggle-all', async (req, res) => {
    const parsed = ToggleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const allIds = mcpManager.getServersInfo().map((s) => s.id);
    await dataStore.setAllMcpServersEnabled(allIds, parsed.data.enabled);
    await Promise.all(
      allIds.map((id) => mcpManager.setServerEnabled(id, parsed.data.enabled)),
    );
    const ctx = buildStatusContext();
    res.json({
      activeProvider: ctx.activeProvider,
      servers: mcpManager.getServersInfo(ctx),
    });
  });

  router.put('/mcp/servers/:id/toggle', async (req, res) => {
    const parsed = ToggleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const exists = mcpManager.getServersInfo().some((s) => s.id === req.params.id);
    if (!exists) {
      res.status(404).json({ error: 'MCP sunucusu bulunamadı.' });
      return;
    }

    await dataStore.setMcpServerEnabled(req.params.id, parsed.data.enabled);
    await mcpManager.setServerEnabled(req.params.id, parsed.data.enabled);
    const ctx = buildStatusContext();
    const server = mcpManager.getServersInfo(ctx).find((s) => s.id === req.params.id);
    res.json({ server });
  });

  router.put('/mcp/servers/:id/copilot-access', async (req, res) => {
    const parsed = CopilotAccessSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const allIds = mcpManager.getServersInfo().map((s) => s.id);
    if (!allIds.includes(req.params.id)) {
      res.status(404).json({ error: 'MCP sunucusu bulunamadı.' });
      return;
    }

    await dataStore.setCopilotMcpAllowed(req.params.id, parsed.data.allowed, allIds);
    const ctx = buildStatusContext();
    const server = mcpManager.getServersInfo(ctx).find((s) => s.id === req.params.id);
    res.json({ server });
  });

  router.post('/mcp/servers/:id/reconnect', async (req, res) => {
    const server = await mcpManager.reconnectServer(req.params.id);
    if (!server) {
      res.status(404).json({ error: 'MCP sunucusu bulunamadı.' });
      return;
    }
    const ctx = buildStatusContext();
    const updated = mcpManager.getServersInfo(ctx).find((s) => s.id === req.params.id);
    res.json({ server: updated ?? server });
  });

  return router;
}
