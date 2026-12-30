import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ApprovalManager } from './agent/approvalManager.js';
import { AgentOrchestrator } from './agent/orchestrator.js';
import { getAgentRuntimeConfig, WORKSPACE_ROOT } from './env.js';
import type { McpManager } from './mcp/manager.js';
import { createChatRouter } from './routes/chat.js';
import { createConfigRouter } from './routes/config.js';
import { createCredentialsRouter } from './routes/credentials.js';
import { createMcpRouter } from './routes/mcp.js';
import { CredentialManager } from './security/credentialManager.js';
import type { DataStore } from './store/dataStore.js';

const GZIP_MIN_BYTES = 2048;

function gzipJsonMiddleware(req: Request, res: Response, next: NextFunction): void {
  const acceptEncoding = req.headers['accept-encoding'];
  const supportsGzip =
    typeof acceptEncoding === 'string' && acceptEncoding.toLowerCase().includes('gzip');
  if (!supportsGzip) {
    next();
    return;
  }

  const origJson = res.json.bind(res);
  res.json = (body: unknown): Response => {
    if (res.headersSent) {
      return origJson(body);
    }
    const serialized = JSON.stringify(body);
    if (serialized === undefined) {
      return origJson(body);
    }
    const raw = Buffer.from(serialized, 'utf8');
    if (raw.length < GZIP_MIN_BYTES) {
      return origJson(body);
    }
    zlib.gzip(raw, (err, compressed) => {
      if (res.headersSent) return;
      if (err) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(raw);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
    });
    return res;
  };
  next();
}

export function createApp(deps: {
  dataStore: DataStore;
  mcpManager: McpManager;
  approvalManager?: ApprovalManager;
  credentialManager?: CredentialManager;
}): Express {
  const app = express();
  const approvalManager =
    deps.approvalManager ??
    new ApprovalManager(getAgentRuntimeConfig().approvalTimeoutMs);
  const credentialManager = deps.credentialManager ?? new CredentialManager();
  const orchestrator = new AgentOrchestrator(
    deps.dataStore,
    deps.mcpManager,
    approvalManager,
  );

  app.use(cors());
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', gzipJsonMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.use('/api', createConfigRouter(deps.dataStore));
  app.use('/api', createCredentialsRouter(credentialManager, deps.mcpManager));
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
