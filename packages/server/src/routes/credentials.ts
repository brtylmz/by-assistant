import { Router } from 'express';
import { z } from 'zod';
import { clearLiteLLMModelsCache } from '../agent/litellm.js';
import type { McpManager } from '../mcp/manager.js';
import type { CredentialManager } from '../security/credentialManager.js';

const SaveCredentialsSchema = z.object({
  entries: z.record(z.string(), z.string()),
});

const ImportEnvSchema = z.object({
  scrubEnvFile: z.boolean().optional(),
});

async function reconnectAffectedServers(
  mcpManager: McpManager,
  serverIds: string[],
): Promise<string[]> {
  if (serverIds.length === 0) return [];
  const enabledIds = new Set(
    mcpManager
      .getServersInfo()
      .filter((s) => s.enabled)
      .map((s) => s.id),
  );
  const targets = serverIds.filter((id) => enabledIds.has(id));
  if (targets.length === 0) return [];
  await Promise.all(targets.map((id) => mcpManager.reconnectServer(id)));
  return targets;
}

export function createCredentialsRouter(
  credentialManager: CredentialManager,
  mcpManager: McpManager,
): Router {
  const router = Router();

  router.get('/credentials', (_req, res) => {
    res.json(credentialManager.getOverview());
  });

  router.put('/credentials', async (req, res) => {
    const parsed = SaveCredentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    try {
      const result = await credentialManager.setCredentials(parsed.data.entries);
      if (result.litellmChanged) {
        clearLiteLLMModelsCache();
      }
      const reconnectedServers = await reconnectAffectedServers(
        mcpManager,
        result.affectedServerIds,
      );
      res.json({
        savedKeys: result.savedKeys,
        reconnectedServers,
        overview: result.overview,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/credentials/:key', async (req, res) => {
    try {
      const result = await credentialManager.deleteCredential(req.params.key);
      if (result.litellmChanged) {
        clearLiteLLMModelsCache();
      }
      const reconnectedServers = await reconnectAffectedServers(
        mcpManager,
        result.affectedServerIds,
      );
      res.json({
        deleted: result.deleted,
        reconnectedServers,
        overview: result.overview,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/credentials/import-env', async (req, res) => {
    const parsed = ImportEnvSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    try {
      const result = await credentialManager.importFromEnvFile({
        scrubEnvFile: parsed.data.scrubEnvFile,
      });
      if (result.litellmChanged) {
        clearLiteLLMModelsCache();
      }
      const reconnectedServers = await reconnectAffectedServers(
        mcpManager,
        result.affectedServerIds,
      );
      res.json({
        importedKeys: result.importedKeys,
        scrubbedKeys: result.scrubbedKeys,
        reconnectedServers,
        overview: result.overview,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  return router;
}
