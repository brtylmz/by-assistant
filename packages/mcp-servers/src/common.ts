import fs from 'node:fs';
import path from 'node:path';
import { buildAuthHeaders, normalizeBaseUrl, type AuthHeaderConfig } from '@by-assistant/shared';

export interface McpTextResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export function okResult(data: unknown): McpTextResult {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: 'text', text }],
  };
}

export function errorResult(message: string): McpTextResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Checks required env vars and returns an actionable Turkish setup message if any are missing.
 */
export function requireEnvVars(vars: string[], serviceLabel: string): string | null {
  const missing = vars.filter((name) => !(process.env[name] ?? '').trim());
  if (missing.length === 0) return null;
  return `${serviceLabel} yapılandırılmamış. Eksik .env değişkenleri: ${missing.join(', ')}. Lütfen kök dizindeki .env dosyasını güncelleyip MCP bağlantısını yenileyin.`;
}

/**
 * Resolves PAT or Basic auth headers from environment variables for Jira/Confluence on-prem.
 */
export function resolveOnPremAuthHeaders(prefix: 'JIRA' | 'CONFLUENCE'): Record<string, string> {
  const authTypeRaw = (process.env[`${prefix}_AUTH_TYPE`] ?? '').trim().toLowerCase();
  const token = (process.env[`${prefix}_API_TOKEN`] ?? '').trim();
  const username = (process.env[`${prefix}_USERNAME`] ?? '').trim();
  const password = process.env[`${prefix}_PASSWORD`] ?? '';

  const authType: AuthHeaderConfig['type'] =
    authTypeRaw === 'basic' || (!token && username && password) ? 'basic' : 'pat';

  if (authType === 'basic') {
    if (!username || !password) {
      throw new Error(
        `${prefix} Basic Auth seçili ancak ${prefix}_USERNAME veya ${prefix}_PASSWORD eksik.`,
      );
    }
    return buildAuthHeaders({ type: 'basic', username, password });
  }

  if (!token) {
    throw new Error(
      `${prefix} PAT Auth için ${prefix}_API_TOKEN (veya Basic Auth için ${prefix}_AUTH_TYPE=basic, ${prefix}_USERNAME, ${prefix}_PASSWORD) tanımlanmalıdır.`,
    );
  }
  return buildAuthHeaders({ type: 'pat', token });
}

export interface NamedServiceProfile {
  name: string;
  baseUrl: string;
  description?: string;
  isDefault?: boolean;
}

export function extractProfileBaseUrl(
  raw: Record<string, unknown>,
  profileLabel: string,
): string {
  const candidate =
    typeof raw.baseUrl === 'string'
      ? raw.baseUrl
      : typeof raw.url === 'string'
        ? raw.url
        : typeof raw.base_url === 'string'
          ? raw.base_url
          : '';
  const normalized = normalizeBaseUrl(candidate);
  if (!normalized) {
    throw new Error(`${profileLabel} için geçerli bir "url" veya "baseUrl" alanı gereklidir.`);
  }
  return normalized;
}

/**
 * Loads named multi-instance profiles from either:
 * 1) A JSON array (or `{ clusters/instances: [...] }`) in `listEnvVar`
 * 2) A path to a JSON file in `listEnvVar`
 * 3) Legacy single-instance env vars via `buildFallback` (used as "default" profile)
 */
export function loadNamedProfiles<T extends NamedServiceProfile>(opts: {
  listEnvVar: string;
  legacyUrlEnvVar: string;
  serviceLabel: string;
  parseEntry: (raw: Record<string, unknown>, index: number) => T;
  buildFallback: () => T | null;
}): T[] {
  const rawEnv = (process.env[opts.listEnvVar] ?? '').trim();
  const profiles: T[] = [];

  if (rawEnv) {
    let jsonText = rawEnv;
    if (!rawEnv.startsWith('[') && !rawEnv.startsWith('{')) {
      const resolvedPath = path.isAbsolute(rawEnv) ? rawEnv : path.resolve(process.cwd(), rawEnv);
      if (!fs.existsSync(resolvedPath)) {
        throw new Error(
          `${opts.serviceLabel} profil dosyası bulunamadı (${opts.listEnvVar}): ${resolvedPath}`,
        );
      }
      jsonText = fs.readFileSync(resolvedPath, 'utf8');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      throw new Error(
        `${opts.listEnvVar} geçerli JSON formatında değil: ${formatError(err)}`,
      );
    }

    let rawItems: unknown[];
    if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.clusters)) {
        rawItems = obj.clusters;
      } else if (Array.isArray(obj.instances)) {
        rawItems = obj.instances;
      } else {
        throw new Error(
          `${opts.listEnvVar} bir JSON dizisi ([...]) veya { "instances": [...] } / { "clusters": [...] } nesnesi olmalıdır.`,
        );
      }
    } else {
      throw new Error(`${opts.listEnvVar} bir JSON dizisi olmalıdır.`);
    }

    const seenNames = new Set<string>();
    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${opts.listEnvVar}[${i}] bir JSON nesnesi olmalıdır.`);
      }
      const parsedProfile = opts.parseEntry(item as Record<string, unknown>, i);
      const nameKey = parsedProfile.name.toLowerCase();
      if (seenNames.has(nameKey)) {
        throw new Error(
          `${opts.listEnvVar} içinde tekrarlayan profil adı: "${parsedProfile.name}"`,
        );
      }
      seenNames.add(nameKey);
      profiles.push(parsedProfile);
    }
  }

  const fallback = opts.buildFallback();
  if (fallback) {
    const hasSameName = profiles.some(
      (p) => p.name.toLowerCase() === fallback.name.toLowerCase(),
    );
    const hasSameUrl = profiles.some(
      (p) => p.baseUrl.toLowerCase() === fallback.baseUrl.toLowerCase(),
    );
    if (!hasSameName && !hasSameUrl) {
      profiles.push(fallback);
    }
  }

  if (profiles.length === 0) {
    throw new Error(
      `${opts.serviceLabel} yapılandırılmamış. Lütfen .env dosyasında ${opts.legacyUrlEnvVar} veya ${opts.listEnvVar} değişkenini tanımlayın.`,
    );
  }

  if (!profiles.some((p) => p.isDefault)) {
    profiles[0].isDefault = true;
  }

  return profiles;
}

export function selectNamedProfile<T extends NamedServiceProfile>(
  profiles: T[],
  requestedName: string | undefined,
  serviceLabel: string,
): T {
  const cleaned = requestedName?.trim();
  if (!cleaned) {
    return profiles.find((p) => p.isDefault) ?? profiles[0];
  }
  const match = profiles.find((p) => p.name.toLowerCase() === cleaned.toLowerCase());
  if (!match) {
    const available = profiles.map((p) => p.name).join(', ');
    throw new Error(
      `${serviceLabel} için "${cleaned}" adında profil bulunamadı. Tanımlı profiller: ${available}`,
    );
  }
  return match;
}
