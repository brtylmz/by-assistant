import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  normalizeBaseUrl,
  onPremFetch,
  readJsonOrThrow,
  stripHtmlToText,
} from '@by-assistant/shared';
import {
  errorResult,
  formatError,
  okResult,
  requireEnvVars,
  resolveOnPremAuthHeaders,
} from '../common.js';

function getConfluenceConfig() {
  const missing = requireEnvVars(['CONFLUENCE_BASE_URL'], 'On-Prem Confluence');
  if (missing) {
    throw new Error(missing);
  }
  const baseUrl = normalizeBaseUrl(process.env.CONFLUENCE_BASE_URL ?? '');
  const headers = {
    ...resolveOnPremAuthHeaders('CONFLUENCE'),
    Accept: 'application/json',
  };
  return { baseUrl, headers };
}

interface ConfluenceSearchResponse {
  totalSize?: number;
  size?: number;
  results: Array<{
    content?: {
      id: string;
      type: string;
      title: string;
      space?: { key: string; name?: string };
      _links?: { webui?: string };
    };
    id?: string;
    title?: string;
    excerpt?: string;
    url?: string;
    space?: { key: string; name?: string };
    _links?: { webui?: string };
  }>;
}

export function createConfluenceServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-confluence',
    version: '0.1.0',
  });

  server.tool(
    'search_pages',
    'On-Prem Confluence dokümanlarında arama yapar (read).',
    {
      query: z.string().optional().describe('Aranacak kelimeler (düz metin)'),
      cql: z.string().optional().describe('Ham CQL sorgusu (query yerine doğrudan CQL vermek için)'),
      space_key: z.string().optional().describe('Opsiyonel Confluence space anahtarı (örn: APIGW)'),
      limit: z.number().int().min(1).max(50).default(15),
    },
    async ({ query, cql, space_key, limit }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        let finalCql = (cql ?? '').trim();
        if (!finalCql) {
          const cleanQuery = (query ?? '').trim();
          if (!cleanQuery) {
            return errorResult('query veya cql parametrelerinden en az biri verilmelidir.');
          }
          const escaped = cleanQuery.replace(/"/g, '\\"');
          finalCql = `type = page AND text ~ "${escaped}"`;
        }
        if (space_key?.trim()) {
          finalCql = `space = "${space_key.trim()}" AND (${finalCql})`;
        }

        const url = `${baseUrl}/rest/api/content/search?cql=${encodeURIComponent(finalCql)}&limit=${limit}&expand=content.space`;
        const res = await onPremFetch(url, { method: 'GET', headers });
        const data = await readJsonOrThrow<ConfluenceSearchResponse>(res, 'Confluence Arama');

        const results = (data.results ?? []).map((item) => {
          const id = item.content?.id ?? item.id ?? '';
          const title = item.content?.title ?? item.title ?? '';
          const space = item.content?.space?.key ?? item.space?.key;
          const webui = item.content?._links?.webui ?? item._links?.webui ?? item.url ?? '';
          const fullUrl = webui.startsWith('http')
            ? webui
            : webui
              ? `${baseUrl}${webui.startsWith('/') ? '' : '/'}${webui}`
              : `${baseUrl}/pages/viewpage.action?pageId=${id}`;

          return {
            id,
            title,
            space,
            excerpt: stripHtmlToText(item.excerpt ?? '', 500),
            url: fullUrl,
          };
        });

        return okResult({ cql: finalCql, count: results.length, results });
      } catch (err) {
        return errorResult(`Confluence search_pages hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_page',
    'ID si verilen Confluence sayfasının tam içeriğini okunabilir metin olarak getirir (read).',
    {
      page_id: z.string().describe('Confluence sayfa ID'),
    },
    async ({ page_id }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const url = `${baseUrl}/rest/api/content/${encodeURIComponent(page_id.trim())}?expand=body.storage,space,version,ancestors`;
        const res = await onPremFetch(url, { method: 'GET', headers });
        const page = await readJsonOrThrow<{
          id: string;
          title: string;
          space?: { key: string; name?: string };
          version?: { number?: number; when?: string; by?: { displayName?: string } };
          ancestors?: Array<{ id: string; title: string }>;
          body?: { storage?: { value?: string } };
          _links?: { webui?: string };
        }>(res, `Confluence Sayfa ${page_id}`);

        const webui = page._links?.webui ?? '';
        return okResult({
          id: page.id,
          title: page.title,
          space: page.space?.key,
          version: page.version?.number,
          updatedAt: page.version?.when,
          updatedBy: page.version?.by?.displayName,
          ancestors: (page.ancestors ?? []).map((a) => ({ id: a.id, title: a.title })),
          url: webui ? `${baseUrl}${webui}` : `${baseUrl}/pages/viewpage.action?pageId=${page.id}`,
          content: stripHtmlToText(page.body?.storage?.value ?? '', 24_000),
        });
      } catch (err) {
        return errorResult(`Confluence get_page hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_spaces',
    'Erişilebilir Confluence space listesini getirir (read).',
    {
      limit: z.number().int().min(1).max(100).default(50),
    },
    async ({ limit }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const res = await onPremFetch(`${baseUrl}/rest/api/space?limit=${limit}`, {
          method: 'GET',
          headers,
        });
        const data = await readJsonOrThrow<{
          results: Array<{ key: string; name: string; type?: string }>;
        }>(res, 'Confluence Space Listesi');
        return okResult({
          count: data.results?.length ?? 0,
          spaces: (data.results ?? []).map((s) => ({
            key: s.key,
            name: s.name,
            type: s.type,
          })),
        });
      } catch (err) {
        return errorResult(`Confluence list_spaces hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_page_children',
    'Bir Confluence sayfasının alt sayfalarını listeler (read).',
    {
      page_id: z.string().describe('Üst Confluence sayfa ID'),
      limit: z.number().int().min(1).max(100).default(50),
    },
    async ({ page_id, limit }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const res = await onPremFetch(
          `${baseUrl}/rest/api/content/${encodeURIComponent(page_id.trim())}/child/page?limit=${limit}`,
          { method: 'GET', headers },
        );
        const data = await readJsonOrThrow<{
          results: Array<{ id: string; title: string; _links?: { webui?: string } }>;
        }>(res, 'Confluence Alt Sayfalar');
        return okResult({
          parent_id: page_id.trim(),
          children: (data.results ?? []).map((c) => ({
            id: c.id,
            title: c.title,
            url: c._links?.webui ? `${baseUrl}${c._links.webui}` : undefined,
          })),
        });
      } catch (err) {
        return errorResult(`Confluence get_page_children hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createConfluenceServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
