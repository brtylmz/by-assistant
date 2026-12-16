import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  buildAuthHeaders,
  normalizeBaseUrl,
  onPremFetch,
  readJsonOrThrow,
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

const FORBIDDEN_INFLUX_KEYWORDS = /\b(DROP|DELETE|CREATE|ALTER|GRANT|REVOKE|KILL|INTO)\b/i;

/**
 * Validates that an InfluxQL statement is strictly read-only (SELECT or SHOW)
 * and contains no stacked statements or mutating keywords.
 */
export function validateReadOnlyInfluxQL(query: string): { ok: true; query: string } | { ok: false; error: string } {
  const cleaned = query.trim().replace(/;+\s*$/, '');
  if (!cleaned) {
    return { ok: false, error: 'InfluxQL sorgusu boş olamaz.' };
  }
  if (cleaned.includes(';')) {
    return { ok: false, error: 'Güvenlik nedeniyle birden fazla (;) InfluxQL ifadesine izin verilmiyor.' };
  }
  if (!/^(SELECT|SHOW)\b/i.test(cleaned)) {
    return { ok: false, error: 'Yalnızca salt okunur SELECT veya SHOW sorgularına izin verilir.' };
  }
  const forbiddenMatch = FORBIDDEN_INFLUX_KEYWORDS.exec(cleaned);
  if (forbiddenMatch) {
    return {
      ok: false,
      error: `Salt okunur olmayan InfluxQL anahtar kelimesi engellendi: ${forbiddenMatch[1]}`,
    };
  }
  return { ok: true, query: cleaned };
}

export interface InfluxDbInstanceProfile extends NamedServiceProfile {
  defaultDb: string;
  username: string;
  password: string;
}

export function loadInfluxInstances(): InfluxDbInstanceProfile[] {
  const globalDb = (process.env.INFLUXDB_DATABASE ?? '').trim();
  const globalUsername = (process.env.INFLUXDB_USERNAME ?? '').trim();
  const globalPassword = process.env.INFLUXDB_PASSWORD ?? '';

  return loadNamedProfiles<InfluxDbInstanceProfile>({
    listEnvVar: 'INFLUXDB_INSTANCES',
    legacyUrlEnvVar: 'INFLUXDB_BASE_URL',
    serviceLabel: 'On-Prem InfluxDB v1',
    parseEntry: (raw, index) => {
      const name =
        typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : `influx-${index + 1}`;
      const baseUrl = extractProfileBaseUrl(raw, `INFLUXDB_INSTANCES[${name}]`);
      const description =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim()
          : undefined;
      const dbRaw =
        typeof raw.database === 'string'
          ? raw.database
          : typeof raw.defaultDatabase === 'string'
            ? raw.defaultDatabase
            : typeof raw.default_database === 'string'
              ? raw.default_database
              : undefined;
      const usernameRaw = typeof raw.username === 'string' ? raw.username : undefined;
      const passwordRaw = typeof raw.password === 'string' ? raw.password : undefined;

      return {
        name,
        baseUrl,
        description,
        isDefault: raw.default === true || raw.isDefault === true,
        defaultDb: (dbRaw ?? globalDb).trim(),
        username: (usernameRaw ?? globalUsername).trim(),
        password: passwordRaw ?? globalPassword,
      };
    },
    buildFallback: () => {
      const legacyUrl = normalizeBaseUrl(process.env.INFLUXDB_BASE_URL ?? '');
      if (!legacyUrl) return null;
      return {
        name: 'default',
        baseUrl: legacyUrl,
        defaultDb: globalDb,
        username: globalUsername,
        password: globalPassword,
      };
    },
  });
}

function getInfluxConfig(instance?: string) {
  const instances = loadInfluxInstances();
  const profile = selectNamedProfile(instances, instance, 'On-Prem InfluxDB v1');

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (profile.username && profile.password) {
    Object.assign(
      headers,
      buildAuthHeaders({ type: 'basic', username: profile.username, password: profile.password }),
    );
  }

  return {
    instance: profile.name,
    baseUrl: profile.baseUrl,
    headers,
    defaultDb: profile.defaultDb,
  };
}

interface InfluxV1Response {
  results?: Array<{
    statement_id?: number;
    error?: string;
    series?: Array<{
      name?: string;
      tags?: Record<string, string>;
      columns: string[];
      values?: unknown[][];
    }>;
  }>;
  error?: string;
}

async function runInfluxQuery(
  query: string,
  database?: string,
  maxRows = 100,
  instance?: string,
): Promise<{
  instance: string;
  query: string;
  database?: string;
  series: Array<{
    name?: string;
    tags?: Record<string, string>;
    rowCount: number;
    truncated: boolean;
    rows: Array<Record<string, unknown>>;
  }>;
}> {
  const validation = validateReadOnlyInfluxQL(query);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const { instance: activeInstance, baseUrl, headers, defaultDb } = getInfluxConfig(instance);
  const db = (database ?? defaultDb).trim();

  const params = new URLSearchParams({ q: validation.query });
  if (db) {
    params.set('db', db);
  }

  const res = await onPremFetch(`${baseUrl}/query?${params.toString()}`, {
    method: 'GET',
    headers,
  });
  const data = await readJsonOrThrow<InfluxV1Response>(res, 'InfluxDB v1 Sorgu');

  if (data.error) {
    throw new Error(data.error);
  }

  const seriesOut: Array<{
    name?: string;
    tags?: Record<string, string>;
    rowCount: number;
    truncated: boolean;
    rows: Array<Record<string, unknown>>;
  }> = [];

  for (const r of data.results ?? []) {
    if (r.error) {
      throw new Error(r.error);
    }
    for (const s of r.series ?? []) {
      const allValues = s.values ?? [];
      const sliced = allValues.slice(0, maxRows);
      const rows = sliced.map((row) => {
        const obj: Record<string, unknown> = {};
        s.columns.forEach((col, idx) => {
          obj[col] = row[idx];
        });
        return obj;
      });
      seriesOut.push({
        name: s.name,
        tags: s.tags,
        rowCount: allValues.length,
        truncated: allValues.length > maxRows,
        rows,
      });
    }
  }

  return {
    instance: activeInstance,
    query: validation.query,
    database: db || undefined,
    series: seriesOut,
  };
}

export function createInfluxDbServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-influxdb',
    version: '0.1.0',
  });

  server.tool(
    'list_instances',
    'Tanımlı InfluxDB v1 ortamlarını / instance profillerini listeler (read).',
    {},
    async () => {
      try {
        const instances = loadInfluxInstances();
        return okResult({
          count: instances.length,
          instances: instances.map((i) => ({
            name: i.name,
            baseUrl: i.baseUrl,
            defaultDatabase: i.defaultDb || undefined,
            description: i.description,
            isDefault: Boolean(i.isDefault),
            hasAuth: Boolean(i.username && i.password),
          })),
        });
      } catch (err) {
        return errorResult(`InfluxDB list_instances hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_databases',
    'InfluxDB v1 üzerindeki veritabanlarını listeler (read).',
    {
      instance: z
        .string()
        .optional()
        .describe('Hedef InfluxDB instance adı (boşsa varsayılan; list_instances ile listelenebilir)'),
    },
    async ({ instance }) => {
      try {
        return okResult(await runInfluxQuery('SHOW DATABASES', undefined, 100, instance));
      } catch (err) {
        return errorResult(`InfluxDB list_databases hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'show_measurements',
    'Veritabanındaki measurement (metrik tablosu) isimlerini listeler (read).',
    {
      database: z.string().optional().describe('Veritabanı adı (boşsa INFLUXDB_DATABASE)'),
      name_regex: z.string().optional().describe('Opsiyonel measurement filtre regex (örn: apigw)'),
      instance: z
        .string()
        .optional()
        .describe('Hedef InfluxDB instance adı (boşsa varsayılan; list_instances ile listelenebilir)'),
    },
    async ({ database, name_regex, instance }) => {
      try {
        const safeRegex = name_regex?.trim().replace(/\//g, '');
        const query = safeRegex
          ? `SHOW MEASUREMENTS WITH MEASUREMENT =~ /${safeRegex}/`
          : 'SHOW MEASUREMENTS';
        return okResult(await runInfluxQuery(query, database, 200, instance));
      } catch (err) {
        return errorResult(`InfluxDB show_measurements hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'show_schema',
    'Bir measurement içindeki tag ve field anahtarlarını listeler (read).',
    {
      measurement: z.string().describe('Measurement adı'),
      database: z.string().optional().describe('Veritabanı adı (boşsa INFLUXDB_DATABASE)'),
      instance: z
        .string()
        .optional()
        .describe('Hedef InfluxDB instance adı (boşsa varsayılan; list_instances ile listelenebilir)'),
    },
    async ({ measurement, database, instance }) => {
      try {
        const escaped = measurement.trim().replace(/"/g, '\\"');
        const [tags, fields] = await Promise.all([
          runInfluxQuery(`SHOW TAG KEYS FROM "${escaped}"`, database, 200, instance),
          runInfluxQuery(`SHOW FIELD KEYS FROM "${escaped}"`, database, 200, instance),
        ]);
        return okResult({
          instance: tags.instance,
          measurement,
          tagKeys: tags.series[0]?.rows ?? [],
          fieldKeys: fields.series[0]?.rows ?? [],
        });
      } catch (err) {
        return errorResult(`InfluxDB show_schema hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'query_metrics',
    'InfluxDB v1 üzerinde salt okunur SELECT veya SHOW InfluxQL sorgusu çalıştırır (read).',
    {
      query: z
        .string()
        .describe('InfluxQL SELECT veya SHOW sorgusu (örn: SELECT mean(latency) FROM apigw WHERE time > now() - 1h GROUP BY time(1m))'),
      database: z.string().optional().describe('Veritabanı adı (boşsa INFLUXDB_DATABASE)'),
      max_rows: z.number().int().min(1).max(500).default(100),
      instance: z
        .string()
        .optional()
        .describe('Hedef InfluxDB instance adı (boşsa varsayılan; list_instances ile listelenebilir)'),
    },
    async ({ query, database, max_rows, instance }) => {
      try {
        return okResult(await runInfluxQuery(query, database, max_rows, instance));
      } catch (err) {
        return errorResult(`InfluxDB query_metrics hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createInfluxDbServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
