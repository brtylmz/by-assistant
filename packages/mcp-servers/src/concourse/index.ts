import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  normalizeBaseUrl,
  onPremFetch,
  OnPremHttpError,
  readJsonOrThrow,
  readTextOrThrow,
} from '@by-assistant/shared';
import {
  errorResult,
  extractProfileBaseUrl,
  formatError,
  loadNamedProfiles,
  okResult,
  selectNamedProfile,
  type NamedServiceProfile,
} from '../common.js';

export interface FlyrcTargetToken {
  target: string;
  api: string;
  team?: string;
  tokenType: string;
  tokenValue: string;
}

interface ConcourseBuildSummaryRaw {
  id: number;
  name?: string;
  status?: string;
  team_name?: string;
  pipeline_name?: string;
  pipeline_instance_vars?: Record<string, unknown>;
  job_name?: string;
  api_url?: string;
  start_time?: number;
  end_time?: number;
  reap_time?: number;
  created_by?: string;
  comment?: string;
}

interface ConcourseJobRaw {
  id?: number;
  name: string;
  pipeline_name?: string;
  team_name?: string;
  paused?: boolean;
  first_logged_build_id?: number;
  next_build?: ConcourseBuildSummaryRaw | null;
  finished_build?: ConcourseBuildSummaryRaw | null;
  inputs?: Array<{ name: string; resource: string; passed?: string[]; trigger?: boolean }>;
  outputs?: Array<{ name: string; resource: string }>;
}

interface ConcoursePipelineRaw {
  id?: number;
  name: string;
  team_name?: string;
  paused?: boolean;
  archived?: boolean;
  public?: boolean;
  last_updated?: number;
  instance_vars?: Record<string, unknown>;
}

interface ConcourseResourceRaw {
  name: string;
  pipeline_name?: string;
  team_name?: string;
  type: string;
  last_checked?: number;
  pinned_version?: Record<string, unknown> | null;
  pin_comment?: string;
  check_error?: string;
  failing_to_check?: boolean;
  icon?: string;
}

interface ConcourseResourceVersionRaw {
  id: number;
  version: Record<string, unknown>;
  metadata?: Array<{ name: string; value: string }>;
  enabled?: boolean;
}

const passwordTokenCache = new Map<
  string,
  {
    token: string;
    expiresAtMs: number;
  }
>();

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses Concourse `~/.flyrc` YAML to extract Bearer token and team for a target or API URL.
 */
export function parseFlyrcToken(
  yamlContent: string,
  opts: { target?: string; baseUrl?: string },
): FlyrcTargetToken | null {
  const entries: FlyrcTargetToken[] = [];
  const lines = yamlContent.split(/\r?\n/);

  let inTargets = false;
  let targetsIndent = -1;
  let currentTarget: {
    target: string;
    indent: number;
    api?: string;
    team?: string;
    tokenType?: string;
    tokenValue?: string;
    inToken: boolean;
    tokenIndent: number;
  } | null = null;

  const flushCurrent = () => {
    if (currentTarget?.api && currentTarget.tokenValue) {
      entries.push({
        target: currentTarget.target,
        api: normalizeBaseUrl(currentTarget.api),
        team: currentTarget.team,
        tokenType: currentTarget.tokenType || 'Bearer',
        tokenValue: currentTarget.tokenValue,
      });
    }
    currentTarget = null;
  };

  for (const rawLine of lines) {
    const withoutComment = rawLine.replace(/^\s*#.*$/, '');
    if (!withoutComment.trim()) continue;
    const indent = rawLine.search(/\S/);
    const trimmed = withoutComment.trim();

    if (!inTargets) {
      if (/^targets\s*:\s*$/.test(trimmed)) {
        inTargets = true;
        targetsIndent = indent;
      }
      continue;
    }

    if (indent <= targetsIndent) {
      flushCurrent();
      inTargets = false;
      continue;
    }

    if (!currentTarget || indent <= currentTarget.indent) {
      flushCurrent();
      const targetMatch = trimmed.match(/^([^:#]+?)\s*:\s*$/);
      if (targetMatch) {
        currentTarget = {
          target: unquoteYamlValue(targetMatch[1]),
          indent,
          inToken: false,
          tokenIndent: -1,
        };
      }
      continue;
    }

    if (currentTarget.inToken && indent <= currentTarget.tokenIndent) {
      currentTarget.inToken = false;
    }

    if (currentTarget.inToken) {
      const kv = trimmed.match(/^(type|value)\s*:\s*(.+)$/);
      if (kv) {
        const val = unquoteYamlValue(kv[2]);
        if (kv[1] === 'type') currentTarget.tokenType = val;
        if (kv[1] === 'value') currentTarget.tokenValue = val;
      }
      continue;
    }

    if (/^token\s*:\s*$/.test(trimmed)) {
      currentTarget.inToken = true;
      currentTarget.tokenIndent = indent;
      continue;
    }

    const kv = trimmed.match(/^(api|team)\s*:\s*(.+)$/);
    if (kv) {
      const val = unquoteYamlValue(kv[2]);
      if (kv[1] === 'api') currentTarget.api = val;
      if (kv[1] === 'team') currentTarget.team = val;
    }
  }
  flushCurrent();

  if (entries.length === 0) return null;

  const targetName = opts.target?.trim();
  if (targetName) {
    const byName = entries.find((e) => e.target === targetName);
    if (byName) return byName;
  }

  const wantedBase = opts.baseUrl ? normalizeBaseUrl(opts.baseUrl).toLowerCase() : '';
  if (wantedBase) {
    const byUrl = entries.find((e) => e.api.toLowerCase() === wantedBase);
    if (byUrl) return byUrl;
  }

  return null;
}

/**
 * Appends Concourse v7/v8 instanced pipeline query parameters (`vars.<k>=<json>`).
 */
export function appendInstanceVars(
  url: string,
  instanceVars?: Record<string, unknown>,
): string {
  if (!instanceVars || Object.keys(instanceVars).length === 0) {
    return url;
  }
  const parsed = new URL(url);
  for (const [k, v] of Object.entries(instanceVars)) {
    parsed.searchParams.append(`vars.${k}`, JSON.stringify(v));
  }
  return parsed.toString();
}

/**
 * Converts a Concourse Unix epoch timestamp (seconds) into ISO-8601 string.
 */
export function formatUnixTimestamp(epochSec?: number | null): string | null {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) {
    return null;
  }
  return new Date(epochSec * 1000).toISOString();
}

function summarizeBuild(b: ConcourseBuildSummaryRaw | null | undefined) {
  if (!b) return null;
  const startIso = formatUnixTimestamp(b.start_time);
  const endIso = formatUnixTimestamp(b.end_time);
  const durationSec =
    typeof b.start_time === 'number' &&
    typeof b.end_time === 'number' &&
    b.end_time >= b.start_time &&
    b.start_time > 0
      ? b.end_time - b.start_time
      : null;

  return {
    id: b.id,
    build_number: b.name,
    status: b.status,
    team_name: b.team_name,
    pipeline_name: b.pipeline_name,
    ...(b.pipeline_instance_vars ? { instance_vars: b.pipeline_instance_vars } : {}),
    job_name: b.job_name,
    start_time: startIso,
    end_time: endIso,
    duration_seconds: durationSec,
    created_by: b.created_by ?? null,
    comment: b.comment ?? null,
  };
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * Extracts readable log lines and status/task markers from Concourse `/api/v1/builds/:id/events` SSE output.
 */
export function parseConcourseBuildEventsSse(
  sseText: string,
  maxChars = 24_000,
): {
  logText: string;
  eventCount: number;
  lastStatus?: string;
  finished: boolean;
  truncated: boolean;
} {
  const chunks: string[] = [];
  let eventCount = 0;
  let lastStatus: string | undefined;
  let finished = false;
  let currentEventName = '';

  for (const rawLine of sseText.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      currentEventName = '';
      continue;
    }
    if (line.startsWith('event:')) {
      currentEventName = line.slice('event:'.length).trim();
      if (currentEventName === 'end') {
        finished = true;
      }
      continue;
    }
    if (!line.startsWith('data:')) continue;

    const jsonText = line.slice('data:'.length).trim();
    if (!jsonText) continue;

    let env: {
      event?: string;
      data?: {
        payload?: string;
        status?: string;
        message?: string;
        exit_status?: number;
        origin?: { id?: string };
        config?: { run?: { path?: string } };
      };
    };
    try {
      env = JSON.parse(jsonText) as typeof env;
    } catch {
      continue;
    }

    eventCount += 1;
    const evType = env.event ?? currentEventName;
    const data = env.data ?? {};

    if (evType === 'log' && typeof data.payload === 'string') {
      chunks.push(data.payload.replace(ANSI_RE, ''));
    } else if (evType === 'error' && typeof data.message === 'string') {
      chunks.push(`\n[ERROR] ${data.message}\n`);
    } else if (evType === 'status' && typeof data.status === 'string') {
      lastStatus = data.status;
      chunks.push(`\n[STATUS] ${data.status}\n`);
    } else if (evType === 'start-task') {
      const originId = data.origin?.id ? ` (${data.origin.id})` : '';
      chunks.push(`\n--- Task Başladı${originId} ---\n`);
    } else if (evType === 'finish-task') {
      const exitStr = typeof data.exit_status === 'number' ? ` exit=${data.exit_status}` : '';
      chunks.push(`\n--- Task Bitti${exitStr} ---\n`);
    }
  }

  let combined = chunks.join('').replace(/\r\n/g, '\n').trim();
  let truncated = false;
  if (combined.length > maxChars) {
    truncated = true;
    combined = `... [İlk ${combined.length - maxChars} karakter kırpıldı, son kısım gösteriliyor]\n\n${combined.slice(-maxChars)}`;
  }

  return {
    logText: combined,
    eventCount,
    lastStatus,
    finished,
    truncated,
  };
}

export interface ConcourseInstanceProfile extends NamedServiceProfile {
  defaultTeam: string;
  staticToken: string;
  username: string;
  password: string;
  flyTarget: string;
  flyrcPath: string;
  allowUnauthenticated: boolean;
}

export function loadConcourseInstances(): ConcourseInstanceProfile[] {
  const globalTeam = (process.env.CONCOURSE_TEAM ?? 'main').trim() || 'main';
  const globalToken = (process.env.CONCOURSE_TOKEN ?? '').trim();
  const globalUsername = (process.env.CONCOURSE_USERNAME ?? '').trim();
  const globalPassword = process.env.CONCOURSE_PASSWORD ?? '';
  const globalFlyTarget = (process.env.CONCOURSE_FLY_TARGET ?? '').trim();
  const globalFlyrcPath =
    (process.env.CONCOURSE_FLYRC_PATH ?? '').trim() || path.join(os.homedir(), '.flyrc');
  const globalAllowUnauth = process.env.CONCOURSE_ALLOW_UNAUTHENTICATED === 'true';

  return loadNamedProfiles<ConcourseInstanceProfile>({
    listEnvVar: 'CONCOURSE_INSTANCES',
    legacyUrlEnvVar: 'CONCOURSE_BASE_URL',
    serviceLabel: 'On-Prem Concourse CI/CD',
    parseEntry: (raw, index) => {
      const name =
        typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : `concourse-${index + 1}`;
      const baseUrl = extractProfileBaseUrl(raw, `CONCOURSE_INSTANCES[${name}]`);
      const description =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim()
          : undefined;
      const teamRaw =
        typeof raw.team === 'string'
          ? raw.team
          : typeof raw.defaultTeam === 'string'
            ? raw.defaultTeam
            : undefined;
      const tokenRaw = typeof raw.token === 'string' ? raw.token : undefined;
      const usernameRaw = typeof raw.username === 'string' ? raw.username : undefined;
      const passwordRaw = typeof raw.password === 'string' ? raw.password : undefined;
      const flyTargetRaw =
        typeof raw.flyTarget === 'string'
          ? raw.flyTarget
          : typeof raw.fly_target === 'string'
            ? raw.fly_target
            : undefined;
      const flyrcPathRaw =
        typeof raw.flyrcPath === 'string'
          ? raw.flyrcPath
          : typeof raw.flyrc_path === 'string'
            ? raw.flyrc_path
            : undefined;
      const allowUnauthRaw =
        typeof raw.allowUnauthenticated === 'boolean'
          ? raw.allowUnauthenticated
          : typeof raw.allow_unauthenticated === 'boolean'
            ? raw.allow_unauthenticated
            : undefined;

      return {
        name,
        baseUrl,
        description,
        isDefault: raw.default === true || raw.isDefault === true,
        defaultTeam: (teamRaw ?? globalTeam).trim() || 'main',
        staticToken: (tokenRaw ?? globalToken).trim(),
        username: (usernameRaw ?? globalUsername).trim(),
        password: passwordRaw ?? globalPassword,
        flyTarget: (flyTargetRaw ?? globalFlyTarget).trim(),
        flyrcPath: (flyrcPathRaw ?? globalFlyrcPath).trim() || path.join(os.homedir(), '.flyrc'),
        allowUnauthenticated: allowUnauthRaw ?? globalAllowUnauth,
      };
    },
    buildFallback: () => {
      const legacyUrl = normalizeBaseUrl(process.env.CONCOURSE_BASE_URL ?? '');
      if (!legacyUrl) return null;
      return {
        name: 'default',
        baseUrl: legacyUrl,
        defaultTeam: globalTeam,
        staticToken: globalToken,
        username: globalUsername,
        password: globalPassword,
        flyTarget: globalFlyTarget,
        flyrcPath: globalFlyrcPath,
        allowUnauthenticated: globalAllowUnauth,
      };
    },
  });
}

function getConcourseEnv(instance?: string): ConcourseInstanceProfile {
  const instances = loadConcourseInstances();
  return selectNamedProfile(instances, instance, 'On-Prem Concourse CI/CD');
}

async function resolveConcourseAuth(
  cfg: ConcourseInstanceProfile,
  forceRefresh = false,
): Promise<{
  headers: Record<string, string>;
  source: string;
  flyrcTeam?: string;
}> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (cfg.staticToken) {
    headers.Authorization = `Bearer ${cfg.staticToken}`;
    return { headers, source: 'env:CONCOURSE_TOKEN' };
  }

  const passCacheKey = `${cfg.baseUrl}:${cfg.username}`;
  const cached = passwordTokenCache.get(passCacheKey);
  if (
    !forceRefresh &&
    cached &&
    Date.now() < cached.expiresAtMs - 30_000
  ) {
    headers.Authorization = `Bearer ${cached.token}`;
    return { headers, source: 'sky:password-cache' };
  }

  try {
    const flyrcRaw = await fs.readFile(cfg.flyrcPath, 'utf8');
    const parsed = parseFlyrcToken(flyrcRaw, {
      target: cfg.flyTarget || undefined,
      baseUrl: cfg.baseUrl,
    });
    if (parsed) {
      headers.Authorization = `${parsed.tokenType} ${parsed.tokenValue}`;
      return {
        headers,
        source: `flyrc:${parsed.target}`,
        flyrcTeam: parsed.team,
      };
    }
  } catch {
    // ~/.flyrc optional
  }

  if (cfg.username && cfg.password) {
    const basicCreds = Buffer.from('fly:Zmx5', 'utf8').toString('base64');
    const form = new URLSearchParams({
      grant_type: 'password',
      username: cfg.username,
      password: cfg.password,
      scope: 'openid profile email federated:id groups',
    });
    const tokenRes = await onPremFetch(`${cfg.baseUrl}/sky/issuer/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicCreds}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });
    const tokenPayload = await readJsonOrThrow<{
      access_token?: string;
      expires_in?: number;
      token_type?: string;
    }>(tokenRes, 'Concourse Token (/sky/issuer/token)');
    if (!tokenPayload.access_token) {
      throw new Error('Concourse /sky/issuer/token yanıtında access_token bulunamadı.');
    }
    const ttlMs =
      typeof tokenPayload.expires_in === 'number' && tokenPayload.expires_in > 60
        ? tokenPayload.expires_in * 1000
        : 3600_000;
    passwordTokenCache.set(passCacheKey, {
      token: tokenPayload.access_token,
      expiresAtMs: Date.now() + ttlMs,
    });
    headers.Authorization = `Bearer ${tokenPayload.access_token}`;
    return { headers, source: 'sky:password' };
  }

  if (cfg.allowUnauthenticated) {
    return { headers, source: 'unauthenticated' };
  }

  throw new Error(
    `Concourse (${cfg.name}) kimlik doğrulaması yapılandırılmamış. CONCOURSE_TOKEN, CONCOURSE_USERNAME + CONCOURSE_PASSWORD veya \`fly login\` (~/.flyrc) gereklidir (public erişim için CONCOURSE_ALLOW_UNAUTHENTICATED=true).`,
  );
}

async function concourseJson<T>(
  apiPath: string,
  options: {
    instance?: string;
    method?: 'GET' | 'POST' | 'PUT';
    body?: unknown;
    instanceVars?: Record<string, unknown>;
    contextLabel: string;
  },
): Promise<T> {
  const cfg = getConcourseEnv(options.instance);
  const targetUrl = appendInstanceVars(`${cfg.baseUrl}${apiPath}`, options.instanceVars);

  const attempt = async (forceRefresh: boolean) => {
    const { headers } = await resolveConcourseAuth(cfg, forceRefresh);
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await onPremFetch(targetUrl, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    return readJsonOrThrow<T>(res, options.contextLabel);
  };

  try {
    return await attempt(false);
  } catch (err) {
    if (err instanceof OnPremHttpError && err.status === 401) {
      passwordTokenCache.delete(`${cfg.baseUrl}:${cfg.username}`);
      return await attempt(true);
    }
    throw err;
  }
}

async function concourseReadBuildEventsStream(
  buildId: number,
  timeoutMs = 10_000,
  instance?: string,
): Promise<string> {
  const cfg = getConcourseEnv(instance);
  const targetUrl = `${cfg.baseUrl}/api/v1/builds/${buildId}/events`;

  const attempt = async (forceRefresh: boolean) => {
    const { headers } = await resolveConcourseAuth(cfg, forceRefresh);
    headers.Accept = 'text/event-stream';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let collected = '';
    try {
      const res = await onPremFetch(targetUrl, {
        method: 'GET',
        headers,
        timeoutMs: timeoutMs + 2_000,
        signal: controller.signal,
      });
      if (!res.ok) {
        return await readTextOrThrow(res, 'Concourse Build Logs');
      }
      if (!res.body) return '';
      const decoder = new TextDecoder();
      for await (const chunk of res.body) {
        collected += decoder.decode(chunk, { stream: true });
        if (collected.includes('event: end') || collected.length > 512_000) {
          controller.abort();
          break;
        }
      }
      collected += decoder.decode();
      return collected;
    } catch (err) {
      if (collected && controller.signal.aborted) {
        return collected;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attempt(false);
  } catch (err) {
    if (err instanceof OnPremHttpError && err.status === 401) {
      passwordTokenCache.delete(`${cfg.baseUrl}:${cfg.username}`);
      return await attempt(true);
    }
    throw err;
  }
}

function resolveTeam(explicitTeam?: string, instance?: string): string {
  const cleaned = explicitTeam?.trim();
  if (cleaned) return cleaned;
  return getConcourseEnv(instance).defaultTeam;
}

export function createConcourseServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-concourse',
    version: '0.1.0',
  });

  const instanceParam = z
    .string()
    .optional()
    .describe('Hedef Concourse ortam/instance adı (boşsa varsayılan; list_instances ile listelenebilir)');

  server.tool(
    'list_instances',
    'Tanımlı Concourse CI/CD ortamlarını / instance profillerini listeler (read).',
    {},
    async () => {
      try {
        const instances = loadConcourseInstances();
        return okResult({
          count: instances.length,
          instances: instances.map((i) => ({
            name: i.name,
            baseUrl: i.baseUrl,
            defaultTeam: i.defaultTeam,
            description: i.description,
            isDefault: Boolean(i.isDefault),
            flyTarget: i.flyTarget || undefined,
          })),
        });
      } catch (err) {
        return errorResult(`Concourse list_instances hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_info',
    'Concourse sunucu sürümünü (örn: 8.3.4), worker sürümünü, aktif team ve kimlik doğrulama durumunu getirir (read).',
    {
      instance: instanceParam,
    },
    async ({ instance }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const auth = await resolveConcourseAuth(cfg);
        const info = await concourseJson<{
          version?: string;
          worker_version?: string;
          external_url?: string;
        }>('/api/v1/info', { instance, contextLabel: 'Concourse Info' });
        return okResult({
          instance: cfg.name,
          baseUrl: cfg.baseUrl,
          defaultTeam: auth.flyrcTeam || cfg.defaultTeam,
          authSource: auth.source,
          ...info,
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_teams',
    'Concourse üzerindeki tüm takımları listeler (read).',
    {
      instance: instanceParam,
    },
    async ({ instance }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const teams = await concourseJson<Array<{ id: number; name: string }>>(
          '/api/v1/teams',
          { instance, contextLabel: 'Concourse Teams' },
        );
        return okResult({ instance: cfg.name, count: teams.length, teams });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_pipelines',
    'Concourse pipeline larını listeler; uygulama adına göre arama, arşiv/duraklatma durumu ve son güncellenme zamanını döner (read).',
    {
      instance: instanceParam,
      team: z.string().optional().describe('Team adı (boşsa CONCOURSE_TEAM veya main)'),
      all_teams: z.boolean().default(false).describe('True ise tüm takımlardaki pipeline ları getirir'),
      search: z.string().optional().describe('Pipeline adında filtreleme (örn: payment-api)'),
      include_archived: z.boolean().default(false).describe('Arşivlenmiş pipeline ları dahil et'),
      only_paused: z.boolean().default(false).describe('Sadece duraklatılmış pipeline ları getir'),
      limit: z.number().int().min(1).max(200).default(100),
    },
    async ({ instance, team, all_teams, search, include_archived, only_paused, limit }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const resolvedTeam = resolveTeam(team, instance);
        const apiPath = all_teams
          ? '/api/v1/pipelines'
          : `/api/v1/teams/${encodeURIComponent(resolvedTeam)}/pipelines`;
        const all = await concourseJson<ConcoursePipelineRaw[]>(apiPath, {
          instance,
          contextLabel: 'Concourse Pipelines',
        });
        const searchLow = search?.trim().toLowerCase() ?? '';
        const filtered = all
          .filter((p) => {
            if (!include_archived && p.archived) return false;
            if (only_paused && !p.paused) return false;
            if (searchLow && !p.name.toLowerCase().includes(searchLow)) return false;
            return true;
          })
          .slice(0, limit)
          .map((p) => ({
            id: p.id,
            name: p.name,
            team_name: p.team_name ?? resolvedTeam,
            paused: Boolean(p.paused),
            archived: Boolean(p.archived),
            public: Boolean(p.public),
            last_updated: formatUnixTimestamp(p.last_updated),
            ...(p.instance_vars ? { instance_vars: p.instance_vars } : {}),
          }));
        return okResult({ instance: cfg.name, count: filtered.length, pipelines: filtered });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'get_pipeline_config',
    'Bir pipeline ın yapılandırmasını (job lar, resource lar, deploy akışı ve config versiyonu) getirir (read).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      team: z.string().optional().describe('Team adı (boşsa varsayılan team)'),
      instance_vars: z.record(z.unknown()).optional().describe('Varsa instanced pipeline değişkenleri'),
    },
    async ({ instance, pipeline, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const cfgResp = await concourseJson<{
          config?: {
            jobs?: Array<{ name: string; plan?: unknown[] }>;
            resources?: Array<{ name: string; type: string; source?: Record<string, unknown> }>;
            resource_types?: Array<{ name: string; type: string }>;
          };
          version?: string;
        }>(`/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/config`, {
          instance,
          instanceVars: instance_vars,
          contextLabel: 'Concourse Pipeline Config',
        });
        const config = cfgResp.config ?? {};
        return okResult({
          instance: cfg.name,
          team: t,
          pipeline,
          config_version: cfgResp.version,
          jobs_summary: (config.jobs ?? []).map((j) => j.name),
          resources_summary: (config.resources ?? []).map((r) => ({
            name: r.name,
            type: r.type,
          })),
          config,
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_jobs',
    'Bir pipeline içindeki tüm job ları, son tamamlanan build durumunu/zamanını ve aktif çalışan build i listeler (read).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      team: z.string().optional().describe('Team adı'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const jobs = await concourseJson<ConcourseJobRaw[]>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/jobs`,
          { instance, instanceVars: instance_vars, contextLabel: 'Concourse Jobs' },
        );
        return okResult({
          instance: cfg.name,
          team: t,
          pipeline,
          count: jobs.length,
          jobs: jobs.map((j) => ({
            name: j.name,
            paused: Boolean(j.paused),
            finished_build: summarizeBuild(j.finished_build),
            next_build: summarizeBuild(j.next_build),
            inputs: (j.inputs ?? []).map((i) => ({
              name: i.name,
              resource: i.resource,
              passed: i.passed ?? [],
              trigger: Boolean(i.trigger),
            })),
            outputs: (j.outputs ?? []).map((o) => ({
              name: o.name,
              resource: o.resource,
            })),
          })),
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_job_builds',
    'Belirli bir job ın geçmiş build listesini (durum, başlangıç/bitiş zamanı, süre, tetikleyen) getirir (read).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      job: z.string().describe('Job adı (örn: deploy-prod)'),
      team: z.string().optional().describe('Team adı'),
      status_filter: z
        .enum(['succeeded', 'failed', 'errored', 'aborted', 'started', 'pending'])
        .optional()
        .describe('Opsiyonel build durum filtresi'),
      limit: z.number().int().min(1).max(100).default(25),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, job, team, status_filter, limit, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const builds = await concourseJson<ConcourseBuildSummaryRaw[]>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/jobs/${encodeURIComponent(job)}/builds?limit=${limit}`,
          { instance, instanceVars: instance_vars, contextLabel: 'Concourse Job Builds' },
        );
        const filtered = builds
          .filter((b) => !status_filter || b.status === status_filter)
          .map((b) => summarizeBuild(b));
        return okResult({
          instance: cfg.name,
          team: t,
          pipeline,
          job,
          count: filtered.length,
          builds: filtered,
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_recent_builds',
    'Takım veya tüm Concourse genelinde son build/deployment geçmişini listeler; hangi uygulama ne zaman taşındı kontrol etmek için idealdir (read).',
    {
      instance: instanceParam,
      team: z.string().optional().describe('Team adı (boşsa varsayılan team)'),
      all_teams: z.boolean().default(false).describe('True ise tüm takımlardaki build leri listeler'),
      pipeline_filter: z.string().optional().describe('Pipeline adında parça eşleşmesi (örn: payment-api)'),
      job_filter: z.string().optional().describe('Job adında parça eşleşmesi (örn: deploy, prod, uat)'),
      status_filter: z
        .enum(['succeeded', 'failed', 'errored', 'aborted', 'started', 'pending'])
        .optional(),
      since_hours: z.number().positive().optional().describe('Sadece son N saat içindeki build leri filtrele'),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ instance, team, all_teams, pipeline_filter, job_filter, status_filter, since_hours, limit }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const apiPath = all_teams
          ? `/api/v1/builds?limit=${limit}`
          : `/api/v1/teams/${encodeURIComponent(t)}/builds?limit=${limit}`;
        const builds = await concourseJson<ConcourseBuildSummaryRaw[]>(apiPath, {
          instance,
          contextLabel: 'Concourse Recent Builds',
        });

        const pipeLow = pipeline_filter?.trim().toLowerCase() ?? '';
        const jobLow = job_filter?.trim().toLowerCase() ?? '';
        const cutoffSec = since_hours ? Date.now() / 1000 - since_hours * 3600 : null;

        const filtered = builds
          .filter((b) => {
            if (pipeLow && !(b.pipeline_name ?? '').toLowerCase().includes(pipeLow)) return false;
            if (jobLow && !(b.job_name ?? '').toLowerCase().includes(jobLow)) return false;
            if (status_filter && b.status !== status_filter) return false;
            if (cutoffSec !== null) {
              const ts = b.end_time || b.start_time || 0;
              if (ts > 0 && ts < cutoffSec) return false;
            }
            return true;
          })
          .map((b) => summarizeBuild(b));

        return okResult({
          instance: cfg.name,
          scope: all_teams ? 'all_teams' : t,
          count: filtered.length,
          builds: filtered,
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'get_build_details',
    'Belirli bir build ID nin detaylarını ve kullandığı input/output resource versiyonlarını/metadata sını (hangi versiyon/commit/tag taşındı) getirir (read).',
    {
      instance: instanceParam,
      build_id: z.number().int().positive().describe('Concourse build ID (sayısal)'),
      include_plan: z.boolean().default(false).describe('True ise build step planını da getirir'),
    },
    async ({ instance, build_id, include_plan }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const [build, resources, plan] = await Promise.all([
          concourseJson<ConcourseBuildSummaryRaw>(`/api/v1/builds/${build_id}`, {
            instance,
            contextLabel: 'Concourse Build Details',
          }),
          concourseJson<{
            inputs?: Array<{
              name: string;
              resource?: string;
              type?: string;
              version?: Record<string, unknown>;
              metadata?: Array<{ name: string; value: string }>;
              first_occurrence?: boolean;
            }>;
            outputs?: Array<{
              name: string;
              type?: string;
              version?: Record<string, unknown>;
              metadata?: Array<{ name: string; value: string }>;
            }>;
          }>(`/api/v1/builds/${build_id}/resources`, {
            instance,
            contextLabel: 'Concourse Build Resources',
          }),
          include_plan
            ? concourseJson<unknown>(`/api/v1/builds/${build_id}/plan`, {
                instance,
                contextLabel: 'Concourse Build Plan',
              }).catch(() => null)
            : Promise.resolve(null),
        ]);

        return okResult({
          instance: cfg.name,
          build: summarizeBuild(build),
          inputs: resources.inputs ?? [],
          outputs: resources.outputs ?? [],
          ...(plan ? { plan } : {}),
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'get_build_logs',
    'Belirli bir build ID nin konsol çıktısını (SSE events akışından metne çevrilmiş) getirir (read).',
    {
      instance: instanceParam,
      build_id: z.number().int().positive().describe('Concourse build ID'),
      max_chars: z.number().int().min(1000).max(60_000).default(24_000),
      timeout_ms: z.number().int().min(1000).max(60_000).default(10_000),
    },
    async ({ instance, build_id, max_chars, timeout_ms }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const rawSse = await concourseReadBuildEventsStream(build_id, timeout_ms, instance);
        const parsed = parseConcourseBuildEventsSse(rawSse, max_chars);
        return okResult({
          instance: cfg.name,
          build_id,
          ...parsed,
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'list_resources',
    'Bir pipeline içindeki tüm resource ları (git repo, docker image, helm/release, s3 vb.), pin edilmiş versiyonları ve check hatalarını listeler (read).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      team: z.string().optional().describe('Team adı'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const resources = await concourseJson<ConcourseResourceRaw[]>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/resources`,
          { instance, instanceVars: instance_vars, contextLabel: 'Concourse Resources' },
        );
        return okResult({
          instance: cfg.name,
          team: t,
          pipeline,
          count: resources.length,
          resources: resources.map((r) => ({
            name: r.name,
            type: r.type,
            last_checked: formatUnixTimestamp(r.last_checked),
            pinned_version: r.pinned_version ?? null,
            pin_comment: r.pin_comment ?? null,
            failing_to_check: Boolean(r.failing_to_check),
            check_error: r.check_error || null,
          })),
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'get_resource_versions',
    'Bir resource un versiyon geçmişini ve opsiyonel olarak seçili versiyonun hangi job/build lere girdi veya çıktı olduğunu getirir (read).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      resource: z.string().describe('Resource adı (örn: app-image, release-tag, git-repo)'),
      team: z.string().optional().describe('Team adı'),
      limit: z.number().int().min(1).max(100).default(20),
      include_builds_for_version_id: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Belirli bir resource_version ID nin input_to ve output_of build lerini getirir'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({
      instance,
      pipeline,
      resource,
      team,
      limit,
      include_builds_for_version_id,
      instance_vars,
    }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const baseResPath = `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/resources/${encodeURIComponent(resource)}`;
        const versions = await concourseJson<ConcourseResourceVersionRaw[]>(
          `${baseResPath}/versions?limit=${limit}`,
          { instance, instanceVars: instance_vars, contextLabel: 'Concourse Resource Versions' },
        );

        let versionUsage: {
          version_id: number;
          input_to: Array<ReturnType<typeof summarizeBuild>>;
          output_of: Array<ReturnType<typeof summarizeBuild>>;
        } | null = null;

        if (include_builds_for_version_id !== undefined) {
          const [inputTo, outputOf] = await Promise.all([
            concourseJson<ConcourseBuildSummaryRaw[]>(
              `${baseResPath}/versions/${include_builds_for_version_id}/input_to`,
              { instance, instanceVars: instance_vars, contextLabel: 'Concourse Version InputTo' },
            ),
            concourseJson<ConcourseBuildSummaryRaw[]>(
              `${baseResPath}/versions/${include_builds_for_version_id}/output_of`,
              { instance, instanceVars: instance_vars, contextLabel: 'Concourse Version OutputOf' },
            ),
          ]);
          versionUsage = {
            version_id: include_builds_for_version_id,
            input_to: inputTo.map((b) => summarizeBuild(b)),
            output_of: outputOf.map((b) => summarizeBuild(b)),
          };
        }

        return okResult({
          instance: cfg.name,
          team: t,
          pipeline,
          resource,
          count: versions.length,
          versions,
          ...(versionUsage ? { version_usage: versionUsage } : {}),
        });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'trigger_job',
    'Bir Concourse job ını manuel olarak tetikler ve yeni build başlatır (write).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      job: z.string().describe('Job adı'),
      team: z.string().optional().describe('Team adı'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, job, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const build = await concourseJson<ConcourseBuildSummaryRaw>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/jobs/${encodeURIComponent(job)}/builds`,
          {
            instance,
            method: 'POST',
            instanceVars: instance_vars,
            contextLabel: 'Concourse Trigger Job',
          },
        );
        return okResult({ ok: true, instance: cfg.name, build: summarizeBuild(build) });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'abort_build',
    'Çalışmakta olan veya bekleyen bir Concourse build ini iptal eder (write).',
    {
      instance: instanceParam,
      build_id: z.number().int().positive().describe('İptal edilecek build ID'),
    },
    async ({ instance, build_id }) => {
      try {
        const cfg = getConcourseEnv(instance);
        await concourseJson<unknown>(`/api/v1/builds/${build_id}/abort`, {
          instance,
          method: 'PUT',
          contextLabel: 'Concourse Abort Build',
        });
        return okResult({ ok: true, instance: cfg.name, build_id, status: 'aborted' });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'set_pipeline_paused',
    'Bir Concourse pipeline ını duraklatır (pause) veya devam ettirir (unpause) (write).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      paused: z.boolean().describe('true = pause, false = unpause'),
      team: z.string().optional().describe('Team adı'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, paused, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const action = paused ? 'pause' : 'unpause';
        await concourseJson<unknown>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/${action}`,
          {
            instance,
            method: 'PUT',
            instanceVars: instance_vars,
            contextLabel: 'Concourse Pipeline Pause',
          },
        );
        return okResult({ ok: true, instance: cfg.name, team: t, pipeline, paused });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.tool(
    'set_job_paused',
    'Bir Concourse job ını duraklatır (pause) veya devam ettirir (unpause) (write).',
    {
      instance: instanceParam,
      pipeline: z.string().describe('Pipeline adı'),
      job: z.string().describe('Job adı'),
      paused: z.boolean().describe('true = pause, false = unpause'),
      team: z.string().optional().describe('Team adı'),
      instance_vars: z.record(z.unknown()).optional(),
    },
    async ({ instance, pipeline, job, paused, team, instance_vars }) => {
      try {
        const cfg = getConcourseEnv(instance);
        const t = resolveTeam(team, instance);
        const action = paused ? 'pause' : 'unpause';
        await concourseJson<unknown>(
          `/api/v1/teams/${encodeURIComponent(t)}/pipelines/${encodeURIComponent(pipeline)}/jobs/${encodeURIComponent(job)}/${action}`,
          {
            instance,
            method: 'PUT',
            instanceVars: instance_vars,
            contextLabel: 'Concourse Job Pause',
          },
        );
        return okResult({ ok: true, instance: cfg.name, team: t, pipeline, job, paused });
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  return server;
}

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const server = createConcourseServer();
  const transport = new StdioServerTransport();
  server.connect(transport).catch((err) => {
    console.error('[MCP concourse] Başlatma hatası:', err);
    process.exit(1);
  });
}
