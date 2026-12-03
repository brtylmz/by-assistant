import { buildAuthHeaders, type AuthHeaderConfig } from '@by-assistant/shared';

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
