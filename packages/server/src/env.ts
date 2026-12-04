import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function findWorkspaceRoot(startDir: string): string {
  let current = startDir;
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { workspaces?: unknown };
        if (Array.isArray(pkg.workspaces)) {
          return current;
        }
      } catch {
        // ignore parse errors
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir, '../../..');
}

export const WORKSPACE_ROOT = findWorkspaceRoot(__dirname);

export function loadWorkspaceEnv(): void {
  const envPath = path.join(WORKSPACE_ROOT, '.env');
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

loadWorkspaceEnv();

export function normalizeLiteLLMBaseUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  trimmed = trimmed.replace(/\/chat\/completions$/i, '');
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

export function getLiteLLMConfig() {
  const rawBaseUrl = (process.env.LITELLM_BASE_URL ?? '').trim();
  const apiBase = normalizeLiteLLMBaseUrl(rawBaseUrl);
  const apiKey = (process.env.LITELLM_API_KEY ?? '').trim();
  const defaultModel = (process.env.LITELLM_DEFAULT_MODEL ?? 'gpt-4o').trim() || 'gpt-4o';
  const configuredModels = (process.env.LITELLM_MODELS ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  return {
    apiBase,
    apiKey,
    defaultModel,
    configuredModels:
      configuredModels.length > 0 ? configuredModels : [defaultModel],
    isConfigured: Boolean(apiBase && apiKey),
  };
}

export function getServerPort(): number {
  const parsed = Number(process.env.PORT ?? '3001');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3001;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number(raw ?? '');
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export function getAgentRuntimeConfig() {
  return {
    litellmTimeoutMs: parsePositiveInt(process.env.LITELLM_TIMEOUT_MS, 600_000, 10_000),
    mcpToolTimeoutMs: parsePositiveInt(process.env.MCP_TOOL_TIMEOUT_MS, 300_000, 5_000),
    maxIterations: parsePositiveInt(process.env.AGENT_MAX_ITERATIONS, 40, 1, 100),
    approvalTimeoutMs: parsePositiveInt(process.env.APPROVAL_TIMEOUT_MS, 1_800_000, 10_000),
  };
}
