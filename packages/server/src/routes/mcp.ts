import { Router } from 'express';
import type { McpManager } from '../mcp/manager.js';

export function createMcpRouter(mcpManager: McpManager): Router {
  const router = Router();

  router.get('/mcp/servers', (_req, res) => {
    res.json({ servers: mcpManager.getServersInfo() });
  });

  router.post('/mcp/servers/:id/reconnect', async (req, res) => {
    const server = await mcpManager.reconnectServer(req.params.id);
    if (!server) {
      res.status(404).json({ error: 'MCP sunucusu bulunamadı.' });
      return;
    }
    res.json({ server });
  });

  return router;
}
