import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type Express } from 'express';
import { ApprovalManager } from './agent/approvalManager.js';
import { AgentOrchestrator } from './agent/orchestrator.js';
import { getAgentRuntimeConfig, WORKSPACE_ROOT } from './env.js';
import type { McpManager } from './mcp/manager.js';
import { createChatRouter } from './routes/chat.js';
import { createConfigRouter } from './routes/config.js';
import { createMcpRouter } from './routes/mcp.js';
import type { DataStore } from './store/dataStore.js';

export function createApp(deps: {
  dataStore: DataStore;
  mcpManager: McpManager;
  approvalManager?: ApprovalManager;
}): Express {
  const app = express();
  const approvalManager =
    deps.approvalManager ??
    new ApprovalManager(getAgentRuntimeConfig().approvalTimeoutMs);
  const orchestrator = new AgentOrchestrator(
    deps.dataStore,
    deps.mcpManager,
    approvalManager,
  );

  app.use(cors());
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.use('/api', createConfigRouter(deps.dataStore));
  app.use('/api', createMcpRouter(deps.mcpManager, deps.dataStore));
  app.use('/api', createChatRouter(deps.dataStore, orchestrator, approvalManager));

  const webDistDir = path.join(WORKSPACE_ROOT, 'packages', 'web', 'dist');
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(webDistDir));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.sendFile(indexHtmlPath);
        return;
      }
      next();
    });
  }

  return app;
}
