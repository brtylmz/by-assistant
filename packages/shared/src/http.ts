import fs from 'node:fs';
import { Agent, fetch as undiciFetch, type Dispatcher, type RequestInit as UndiciRequestInit } from 'undici';

export interface OnPremTlsOptions {
  allowInsecureTls?: boolean;
  customCaCertPath?: string;
}

let cachedDispatcherKey: string | null = null;
let cachedDispatcher: Dispatcher | undefined;

/**
 * Builds or reuses an undici Agent configured for corporate on-prem TLS
 * and disables undici's built-in 300s headers/body timeouts so AbortSignal.timeout
 * controls request duration cleanly.
 */
export function createOnPremDispatcher(options?: OnPremTlsOptions): Dispatcher {
  const allowInsecureTls =
    options?.allowInsecureTls ?? process.env.ALLOW_INSECURE_TLS === 'true';
  const customCaCertPath =
    (options?.customCaCertPath ?? process.env.CUSTOM_CA_CERT_PATH ?? '').trim();

  const key = `${allowInsecureTls ? '1' : '0'}:${customCaCertPath}`;
  if (cachedDispatcher && cachedDispatcherKey === key) {
    return cachedDispatcher;
  }

  const connect: { rejectUnauthorized?: boolean; ca?: Buffer } = {};
  if (allowInsecureTls) {
    connect.rejectUnauthorized = false;
  }
  if (customCaCertPath) {
    connect.ca = fs.readFileSync(customCaCertPath);
  }

  cachedDispatcher = new Agent({
    headersTimeout: 0,
    bodyTimeout: 0,
    ...(Object.keys(connect).length > 0 ? { connect } : {}),
  });
  cachedDispatcherKey = key;
  return cachedDispatcher;
}

export interface OnPremFetchOptions extends Omit<UndiciRequestInit, 'dispatcher'> {
  timeoutMs?: number;
  tls?: OnPremTlsOptions;
}

export class OnPremHttpError extends Error {
  readonly status: number;
  readonly bodySnippet: string;

  constructor(message: string, status: number, bodySnippet: string) {
    super(message);
    this.name = 'OnPremHttpError';
    this.status = status;
    this.bodySnippet = bodySnippet;
  }
}

/**
 * Wrapper around undici.fetch supporting corporate TLS, timeouts, and safe error formatting.
 */
export async function onPremFetch(
  url: string,
  options: OnPremFetchOptions = {},
): Promise<Awaited<ReturnType<typeof undiciFetch>>> {
  const { timeoutMs = 30_000, tls, signal, ...rest } = options;
  const dispatcher = createOnPremDispatcher(tls);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([signal as AbortSignal, timeoutSignal])
    : timeoutSignal;

  try {
    return await undiciFetch(url, {
      ...rest,
      dispatcher,
      signal: combinedSignal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const cause =
      err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
    const isTlsError =
      /certificate|self[- ]signed|unable to verify|CERT_|DEPTH_ZERO/i.test(message + cause);
    const hint = isTlsError
      ? ' [İpucu: Şirket self-signed sertifikası için .env içinde ALLOW_INSECURE_TLS=true veya CUSTOM_CA_CERT_PATH ayarlayın]'
      : '';
    throw new Error(`HTTP bağlantı hatası (${sanitizeUrl(url)}): ${message}${cause}${hint}`);
  }
}

/**
 * Ensures response is ok; otherwise throws OnPremHttpError with a concise body snippet.
 */
export async function readJsonOrThrow<T>(
  response: Awaited<ReturnType<typeof undiciFetch>>,
  contextLabel: string,
): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    const snippet = text.replace(/\s+/g, ' ').slice(0, 400);
    throw new OnPremHttpError(
      `${contextLabel} HTTP ${response.status} ${response.statusText}: ${snippet}`,
      response.status,
      snippet,
    );
  }
  if (!text.trim()) {
    return {} as T;
  }
  return JSON.parse(text) as T;
}

export async function readTextOrThrow(
  response: Awaited<ReturnType<typeof undiciFetch>>,
  contextLabel: string,
): Promise<string> {
  const text = await response.text();
  if (!response.ok) {
    const snippet = text.replace(/\s+/g, ' ').slice(0, 400);
    throw new OnPremHttpError(
      `${contextLabel} HTTP ${response.status} ${response.statusText}: ${snippet}`,
      response.status,
      snippet,
    );
  }
  return text;
}

export interface AuthHeaderConfig {
  type: 'pat' | 'basic';
  token?: string;
  username?: string;
  password?: string;
}

/**
 * Builds Authorization headers for Bearer PAT or Basic authentication.
 */
export function buildAuthHeaders(config: AuthHeaderConfig): Record<string, string> {
  if (config.type === 'basic') {
    const user = config.username ?? '';
    const pass = config.password ?? '';
    if (!user || !pass) {
      throw new Error('Basic auth için kullanıcı adı ve şifre gereklidir.');
    }
    const encoded = Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
    return { Authorization: `Basic ${encoded}` };
  }

  const token = (config.token ?? '').trim();
  if (!token) {
    throw new Error('PAT auth için API token gereklidir.');
  }
  return { Authorization: `Bearer ${token}` };
}

/**
 * Strips Confluence storage HTML tags into readable, LLM-friendly plain text.
 */
export function stripHtmlToText(html: string, maxChars = 16_000): string {
  if (!html) return '';
  const decoded = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<td[^>]*>/gi, ' | ')
    .replace(/<th[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (decoded.length <= maxChars) {
    return decoded;
  }
  return `${decoded.slice(0, maxChars)}\n\n... [İçerik ${maxChars} karakter sınırında kırpıldı]`;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function sanitizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}
