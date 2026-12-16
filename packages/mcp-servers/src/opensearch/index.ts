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

export interface OpenSearchClusterProfile extends NamedServiceProfile {
  defaultIndex: string;
  apiKey: string;
  username: string;
  password: string;
}

export function loadOpenSearchClusters(): OpenSearchClusterProfile[] {
  const globalApiKey = (process.env.OPENSEARCH_API_KEY ?? '').trim();
  const globalUsername = (process.env.OPENSEARCH_USERNAME ?? '').trim();
  const globalPassword = process.env.OPENSEARCH_PASSWORD ?? '';
  const globalDefaultIndex = (process.env.OPENSEARCH_DEFAULT_INDEX ?? 'apigw-logs-*').trim();

  return loadNamedProfiles<OpenSearchClusterProfile>({
    listEnvVar: 'OPENSEARCH_CLUSTERS',
    legacyUrlEnvVar: 'OPENSEARCH_BASE_URL',
    serviceLabel: 'On-Prem OpenSearch',
    parseEntry: (raw, index) => {
      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `cluster-${index + 1}`;
      const baseUrl = extractProfileBaseUrl(raw, `OPENSEARCH_CLUSTERS[${name}]`);
      const description = typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : undefined;
      const defaultIndexRaw =
        typeof raw.defaultIndex === 'string'
          ? raw.defaultIndex
          : typeof raw.default_index === 'string'
            ? raw.default_index
            : undefined;
      const apiKeyRaw =
        typeof raw.apiKey === 'string'
          ? raw.apiKey
          : typeof raw.api_key === 'string'
            ? raw.api_key
            : undefined;
      const usernameRaw = typeof raw.username === 'string' ? raw.username : undefined;
      const passwordRaw = typeof raw.password === 'string' ? raw.password : undefined;

      return {
        name,
        baseUrl,
        description,
        isDefault: raw.default === true || raw.isDefault === true,
        defaultIndex: (defaultIndexRaw ?? globalDefaultIndex).trim() || 'apigw-logs-*',
        apiKey: (apiKeyRaw ?? globalApiKey).trim(),
        username: (usernameRaw ?? globalUsername).trim(),
        password: passwordRaw ?? globalPassword,
      };
    },
    buildFallback: () => {
      const legacyUrl = normalizeBaseUrl(process.env.OPENSEARCH_BASE_URL ?? '');
      if (!legacyUrl) return null;
      return {
        name: 'default',
        baseUrl: legacyUrl,
        defaultIndex: globalDefaultIndex || 'apigw-logs-*',
        apiKey: globalApiKey,
        username: globalUsername,
        password: globalPassword,
      };
    },
  });
}

function getOpenSearchConfig(cluster?: string) {
  const clusters = loadOpenSearchClusters();
  const profile = selectNamedProfile(clusters, cluster, 'On-Prem OpenSearch');

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  if (profile.apiKey) {
    headers.Authorization = `ApiKey ${profile.apiKey}`;
  } else if (profile.username && profile.password) {
    Object.assign(
      headers,
      buildAuthHeaders({ type: 'basic', username: profile.username, password: profile.password }),
    );
  }

  return {
    cluster: profile.name,
    baseUrl: profile.baseUrl,
    headers,
    defaultIndex: profile.defaultIndex,
  };
}

function flattenMappingProperties(
  props: Record<string, unknown>,
  prefix = '',
  out: Array<{ field: string; type: string }> = [],
): Array<{ field: string; type: string }> {
  for (const [key, val] of Object.entries(props)) {
    if (!val || typeof val !== 'object') continue;
    const node = val as Record<string, unknown>;
    const fieldName = prefix ? `${prefix}.${key}` : key;
    if (typeof node.type === 'string') {
      out.push({ field: fieldName, type: node.type });
    }
    if (node.fields && typeof node.fields === 'object') {
      flattenMappingProperties(node.fields as Record<string, unknown>, fieldName, out);
    }
    if (node.properties && typeof node.properties === 'object') {
      flattenMappingProperties(node.properties as Record<string, unknown>, fieldName, out);
    }
  }
  return out;
}

export function createOpenSearchServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-opensearch',
    version: '0.1.0',
  });

  server.tool(
    'list_clusters',
    'Tanımlı OpenSearch ortamlarını / cluster profillerini listeler (read).',
    {},
    async () => {
      try {
        const clusters = loadOpenSearchClusters();
        return okResult({
          count: clusters.length,
          clusters: clusters.map((c) => ({
            name: c.name,
            baseUrl: c.baseUrl,
            defaultIndex: c.defaultIndex,
            description: c.description,
            isDefault: Boolean(c.isDefault),
            authType: c.apiKey ? 'apiKey' : c.username && c.password ? 'basic' : 'none',
          })),
        });
      } catch (err) {
        return errorResult(`OpenSearch list_clusters hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_indices',
    'OpenSearch üzerindeki indexleri desen ile listeler (read).',
    {
      pattern: z.string().default('*').describe('Index deseni (örn: apigw-*, logs-*)'),
      cluster: z
        .string()
        .optional()
        .describe('Hedef OpenSearch cluster adı (boşsa varsayılan; list_clusters ile listelenebilir)'),
    },
    async ({ pattern, cluster }) => {
      try {
        const { cluster: activeCluster, baseUrl, headers } = getOpenSearchConfig(cluster);
        const url = `${baseUrl}/_cat/indices/${encodeURIComponent(pattern.trim())}?format=json&s=index`;
        const res = await onPremFetch(url, { method: 'GET', headers });
        const indices = await readJsonOrThrow<
          Array<{
            index: string;
            health?: string;
            status?: string;
            'docs.count'?: string;
            'store.size'?: string;
          }>
        >(res, 'OpenSearch Index Listesi');
        return okResult({
          cluster: activeCluster,
          count: indices.length,
          indices: indices.slice(0, 100).map((idx) => ({
            index: idx.index,
            health: idx.health,
            status: idx.status,
            docsCount: idx['docs.count'],
            storeSize: idx['store.size'],
          })),
        });
      } catch (err) {
        return errorResult(`OpenSearch list_indices hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_index_mapping',
    'Belirtilen OpenSearch indexinin alan adlarını ve tiplerini düzleştirilmiş liste olarak döner (read).',
    {
      index: z.string().optional().describe('Index veya pattern (boşsa OPENSEARCH_DEFAULT_INDEX)'),
      cluster: z
        .string()
        .optional()
        .describe('Hedef OpenSearch cluster adı (boşsa varsayılan; list_clusters ile listelenebilir)'),
    },
    async ({ index, cluster }) => {
      try {
        const { cluster: activeCluster, baseUrl, headers, defaultIndex } = getOpenSearchConfig(cluster);
        const targetIndex = (index ?? defaultIndex).trim();
        const res = await onPremFetch(
          `${baseUrl}/${encodeURIComponent(targetIndex)}/_mapping`,
          { method: 'GET', headers },
        );
        const mapping = await readJsonOrThrow<
          Record<string, { mappings?: { properties?: Record<string, unknown> } }>
        >(res, 'OpenSearch Mapping');

        const fieldsMap = new Map<string, string>();
        for (const indexObj of Object.values(mapping)) {
          const props = indexObj?.mappings?.properties;
          if (props) {
            for (const f of flattenMappingProperties(props)) {
              fieldsMap.set(f.field, f.type);
            }
          }
        }
        const fields = Array.from(fieldsMap.entries())
          .map(([field, type]) => ({ field, type }))
          .sort((a, b) => a.field.localeCompare(b.field));

        return okResult({
          cluster: activeCluster,
          index: targetIndex,
          fieldCount: fields.length,
          fields: fields.slice(0, 300),
        });
      } catch (err) {
        return errorResult(`OpenSearch get_index_mapping hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'search_logs',
    'OpenSearch üzerinde API Gateway loglarını zaman aralığı, query_string veya ham DSL ile arar (read).',
    {
      index: z.string().optional().describe('Index adı veya pattern (boşsa OPENSEARCH_DEFAULT_INDEX)'),
      cluster: z
        .string()
        .optional()
        .describe('Hedef OpenSearch cluster adı (boşsa varsayılan; list_clusters ile listelenebilir)'),
      query_string: z
        .string()
        .optional()
        .describe('Lucene query_string (örn: status:502 AND service:payment-api)'),
      time_field: z.string().default('@timestamp').describe('Zaman alanı adı'),
      from: z.string().default('now-1h').describe('Başlangıç zamanı (örn: now-1h, 2026-12-03T10:00:00Z)'),
      to: z.string().default('now').describe('Bitiş zamanı'),
      filters: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe('Eşitlik filtreleri (örn: {"status": 500, "route": "/api/orders"})'),
      size: z.number().int().min(1).max(100).default(25).describe('Döndürülecek log sayısı'),
      raw_dsl: z
        .string()
        .optional()
        .describe('Doğrudan OpenSearch JSON DSL gövdesi göndermek için'),
    },
    async ({ index, cluster, query_string, time_field, from, to, filters, size, raw_dsl }) => {
      try {
        const { cluster: activeCluster, baseUrl, headers, defaultIndex } = getOpenSearchConfig(cluster);
        const targetIndex = (index ?? defaultIndex).trim();

        let body: Record<string, unknown>;
        if (raw_dsl?.trim()) {
          body = JSON.parse(raw_dsl) as Record<string, unknown>;
          if (typeof body.size !== 'number' || body.size > 100) {
            body.size = size;
          }
        } else {
          const must: unknown[] = [];
          const filter: unknown[] = [
            {
              range: {
                [time_field]: { gte: from, lte: to },
              },
            },
          ];
          if (query_string?.trim()) {
            must.push({
              query_string: { query: query_string.trim() },
            });
          }
          if (filters) {
            for (const [k, v] of Object.entries(filters)) {
              filter.push({ term: { [k]: v } });
            }
          }
          body = {
            size,
            sort: [{ [time_field]: { order: 'desc' } }],
            query: {
              bool: {
                must: must.length > 0 ? must : [{ match_all: {} }],
                filter,
              },
            },
          };
        }

        const res = await onPremFetch(
          `${baseUrl}/${encodeURIComponent(targetIndex)}/_search`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
        );
        const data = await readJsonOrThrow<{
          took?: number;
          hits?: {
            total?: { value?: number } | number;
            hits?: Array<{ _index: string; _id: string; _source: Record<string, unknown> }>;
          };
        }>(res, 'OpenSearch Log Arama');

        const total =
          typeof data.hits?.total === 'number'
            ? data.hits.total
            : (data.hits?.total?.value ?? 0);

        return okResult({
          cluster: activeCluster,
          index: targetIndex,
          tookMs: data.took,
          totalHits: total,
          returned: data.hits?.hits?.length ?? 0,
          hits: (data.hits?.hits ?? []).map((h) => ({
            _index: h._index,
            _id: h._id,
            ...h._source,
          })),
        });
      } catch (err) {
        return errorResult(`OpenSearch search_logs hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'aggregate_logs',
    'Belirtilen alan üzerinde OpenSearch terms aggregation çalıştırır (örn: en çok 5xx veren endpointler) (read).',
    {
      field: z.string().describe('Gruplanacak alan adı (örn: status, path.keyword, service.keyword)'),
      index: z.string().optional().describe('Index adı veya pattern'),
      cluster: z
        .string()
        .optional()
        .describe('Hedef OpenSearch cluster adı (boşsa varsayılan; list_clusters ile listelenebilir)'),
      query_string: z.string().optional().describe('Opsiyonel Lucene filtresi'),
      time_field: z.string().default('@timestamp'),
      from: z.string().default('now-1h'),
      to: z.string().default('now'),
      top_n: z.number().int().min(1).max(50).default(15),
    },
    async ({ field, index, cluster, query_string, time_field, from, to, top_n }) => {
      try {
        const { cluster: activeCluster, baseUrl, headers, defaultIndex } = getOpenSearchConfig(cluster);
        const targetIndex = (index ?? defaultIndex).trim();

        const must: unknown[] = query_string?.trim()
          ? [{ query_string: { query: query_string.trim() } }]
          : [{ match_all: {} }];

        const body = {
          size: 0,
          query: {
            bool: {
              must,
              filter: [{ range: { [time_field]: { gte: from, lte: to } } }],
            },
          },
          aggs: {
            breakdown: {
              terms: { field, size: top_n },
            },
          },
        };

        const res = await onPremFetch(
          `${baseUrl}/${encodeURIComponent(targetIndex)}/_search`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
        );
        const data = await readJsonOrThrow<{
          hits?: { total?: { value?: number } | number };
          aggregations?: {
            breakdown?: { buckets?: Array<{ key: string | number; doc_count: number }> };
          };
        }>(res, 'OpenSearch Aggregation');

        const total =
          typeof data.hits?.total === 'number'
            ? data.hits.total
            : (data.hits?.total?.value ?? 0);

        return okResult({
          cluster: activeCluster,
          index: targetIndex,
          field,
          totalMatchingDocs: total,
          buckets: data.aggregations?.breakdown?.buckets ?? [],
        });
      } catch (err) {
        return errorResult(`OpenSearch aggregate_logs hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createOpenSearchServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
