import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmProvider } from '@by-assistant/shared';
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

export const DEFAULT_COPILOT_ALLOWED_MCPS = [
  'filesystem',
  'terminal',
  'browser',
  'desktop',
];

const DEFAULT_COPILOT_MODELS = [
  'claude-sonnet-4.5',
  'gpt-5',
  'gpt-4.1',
  'gemini-2.5-pro',
];

export function parseModelSelection(activeModel: string): {
  provider: LlmProvider;
  model: string;
} {
  const trimmed = activeModel.trim();
  if (trimmed.toLowerCase().startsWith('copilot:')) {
    const modelName = trimmed.slice('copilot:'.length).trim() || DEFAULT_COPILOT_MODELS[0];
    return { provider: 'copilot', model: modelName };
  }
  return { provider: 'litellm', model: trimmed };
}

const COPILOT_CLI_CACHE_TTL_MS = 60_000;
let copilotCliCache: { key: string; value: string | null; expiresAt: number } | null = null;

export function clearCopilotCliCache(): void {
  copilotCliCache = null;
}

export function detectCopilotCli(
  env?: NodeJS.ProcessEnv,
  execFn?: (file: string, args: string[]) => string,
  platform?: NodeJS.Platform,
): string | null {
  const isDefaultCall = env === undefined && execFn === undefined && platform === undefined;
  const resolvedEnv = env ?? process.env;
  const resolvedPlatform = platform ?? process.platform;
  const resolvedExec =
    execFn ??
    ((file: string, args: string[]) =>
      execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));

  const cacheKey = `${resolvedEnv.COPILOT_CLI_PATH ?? ''}\0${resolvedEnv.PATH ?? ''}`;
  if (isDefaultCall && copilotCliCache && copilotCliCache.key === cacheKey && Date.now() < copilotCliCache.expiresAt) {
    return copilotCliCache.value;
  }

  let result: string | null = null;
  const custom = (resolvedEnv.COPILOT_CLI_PATH ?? '').trim();
  if (custom) {
    result = custom;
  } else {
    const cmd = resolvedPlatform === 'win32' ? 'where' : 'which';
    try {
      const out = resolvedExec(cmd, ['copilot']).trim();
      const candidates = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (candidates.length > 0) {
        if (resolvedPlatform === 'win32') {
          const preferredOrder = [/\.exe$/i, /\.cmd$/i, /\.bat$/i, /\.com$/i];
          let matched: string | undefined;
          for (const pattern of preferredOrder) {
            matched = candidates.find((c) => pattern.test(c));
            if (matched) break;
          }
          result = matched ?? candidates.find((c) => !/\.ps1$/i.test(c)) ?? candidates[0];
        } else {
          result = candidates[0];
        }
      }
    } catch {
      result = null;
    }
  }

  if (isDefaultCall) {
    copilotCliCache = {
      key: cacheKey,
      value: result,
      expiresAt: Date.now() + COPILOT_CLI_CACHE_TTL_MS,
    };
  }
  return result;
}

export function getCopilotConfig() {
  const enabled = process.env.COPILOT_ENABLED !== 'false';
  const cliPath = enabled ? detectCopilotCli() : null;
  const modelsRaw = (process.env.COPILOT_MODELS ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const models = modelsRaw.length > 0 ? modelsRaw : DEFAULT_COPILOT_MODELS;

  const allowedRaw = (process.env.COPILOT_ALLOWED_MCPS ?? '').trim();
  const allowAllByDefault = allowedRaw.toLowerCase() === 'all';
  const defaultAllowedMcps = allowedRaw
    ? allowAllByDefault
      ? []
      : allowedRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
    : DEFAULT_COPILOT_ALLOWED_MCPS;

  const allowAllPermissions = process.env.COPILOT_ALLOW_ALL === 'true';

  return {
    enabled,
    available: Boolean(enabled && cliPath),
    cliPath,
    models,
    allowAllByDefault,
    defaultAllowedMcps,
    allowAllPermissions,
  };
}

export function getServerPort(): number {
  const parsed = Number(process.env.PORT ?? '3001');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3001;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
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
    historyMaxMessages: parsePositiveInt(process.env.AGENT_HISTORY_MAX_MESSAGES, 24, 4, 200),
    historyMaxChars: parsePositiveInt(process.env.AGENT_HISTORY_MAX_CHARS, 48_000, 4_000, 400_000),
  };
}
