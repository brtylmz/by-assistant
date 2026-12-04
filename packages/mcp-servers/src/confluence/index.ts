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

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMarkdown(line: string): string {
  const escaped = escapeXml(line);
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * Converts plain text, lightweight markdown, or raw XHTML storage markup into
 * Confluence Server/DC storage XHTML.
 */
export function toConfluenceStorageHtml(
  content: string,
  format: 'storage' | 'markdown' | 'text' = 'markdown',
): string {
  const trimmed = content.trim();
  if (!trimmed) return '<p></p>';
  if (format === 'storage') {
    return trimmed;
  }
  if (format === 'text') {
    return trimmed
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeXml(para).replace(/\n/g, '<br />')}</p>`)
      .join('\n');
  }

  // markdown -> Confluence XHTML storage
  const lines = trimmed.split(/\r?\n/);
  const out: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    if (rawLine.trimStart().startsWith('```')) {
      closeList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        out.push(`<pre><code>${escapeXml(codeLines.join('\n'))}</code></pre>`);
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      out.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`);
      continue;
    }

    const listMatch = /^[-*]\s+(.+)$/.exec(line);
    if (listMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(listMatch[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${formatInlineMarkdown(line)}</p>`);
  }

  closeList();
  if (inCodeBlock) {
    out.push(`<pre><code>${escapeXml(codeLines.join('\n'))}</code></pre>`);
  }

  return out.join('\n');
}

function getConfluenceConfig() {
  const missing = requireEnvVars(['CONFLUENCE_BASE_URL'], 'On-Prem Confluence');
  if (missing) {
    throw new Error(missing);
  }
  const baseUrl = normalizeBaseUrl(process.env.CONFLUENCE_BASE_URL ?? '');
  const headers = {
    ...resolveOnPremAuthHeaders('CONFLUENCE'),
    Accept: 'application/json',
    'Content-Type': 'application/json',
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

interface ConfluencePageDetail {
  id: string;
  title: string;
  space?: { key: string; name?: string };
  version?: { number?: number; when?: string; by?: { displayName?: string } };
  ancestors?: Array<{ id: string; title: string }>;
  body?: { storage?: { value?: string } };
  _links?: { webui?: string };
}

function resolvePageUrl(baseUrl: string, id: string, webui?: string): string {
  if (!webui) return `${baseUrl}/pages/viewpage.action?pageId=${id}`;
  if (webui.startsWith('http')) return webui;
  return `${baseUrl}${webui.startsWith('/') ? '' : '/'}${webui}`;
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

          return {
            id,
            title,
            space,
            excerpt: stripHtmlToText(item.excerpt ?? '', 500),
            url: resolvePageUrl(baseUrl, id, webui),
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
    'ID si verilen Confluence sayfasının içeriğini ve sürüm bilgisini getirir (read).',
    {
      page_id: z.string().describe('Confluence sayfa ID'),
      include_raw_storage: z
        .boolean()
        .default(false)
        .describe('true ise ham XHTML storage içeriğini de döner (karmaşık güncellemeler için)'),
    },
    async ({ page_id, include_raw_storage }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const url = `${baseUrl}/rest/api/content/${encodeURIComponent(page_id.trim())}?expand=body.storage,space,version,ancestors`;
        const res = await onPremFetch(url, { method: 'GET', headers });
        const page = await readJsonOrThrow<ConfluencePageDetail>(
          res,
          `Confluence Sayfa ${page_id}`,
        );

        const rawStorage = page.body?.storage?.value ?? '';
        return okResult({
          id: page.id,
          title: page.title,
          space: page.space?.key,
          version: page.version?.number,
          updatedAt: page.version?.when,
          updatedBy: page.version?.by?.displayName,
          ancestors: (page.ancestors ?? []).map((a) => ({ id: a.id, title: a.title })),
          url: resolvePageUrl(baseUrl, page.id, page._links?.webui),
          content: stripHtmlToText(rawStorage, 24_000),
          ...(include_raw_storage
            ? {
                rawStorage:
                  rawStorage.length > 24_000
                    ? `${rawStorage.slice(0, 24_000)}\n... [kırpıldı]`
                    : rawStorage,
              }
            : {}),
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

  server.tool(
    'create_page',
    'On-Prem Confluence üzerinde yeni bir sayfa oluşturur (write - onay gerektirir).',
    {
      space_key: z.string().describe('Sayfanın açılacağı space anahtarı (örn: APIGW)'),
      title: z.string().describe('Yeni sayfa başlığı'),
      content: z.string().describe('Sayfa içeriği (markdown, düz metin veya storage XHTML)'),
      format: z
        .enum(['markdown', 'storage', 'text'])
        .default('markdown')
        .describe('İçerik formatı (varsayılan: markdown)'),
      parent_page_id: z
        .string()
        .optional()
        .describe('Opsiyonel üst sayfa ID (alt sayfa olarak açmak için)'),
    },
    async ({ space_key, title, content, format, parent_page_id }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const storageHtml = toConfluenceStorageHtml(content, format);
        const payload: Record<string, unknown> = {
          type: 'page',
          title: title.trim(),
          space: { key: space_key.trim() },
          body: {
            storage: {
              value: storageHtml,
              representation: 'storage',
            },
          },
        };
        if (parent_page_id?.trim()) {
          payload.ancestors = [{ id: parent_page_id.trim() }];
        }

        const res = await onPremFetch(`${baseUrl}/rest/api/content`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        const created = await readJsonOrThrow<ConfluencePageDetail>(
          res,
          'Confluence Sayfa Oluşturma',
        );

        return okResult({
          ok: true,
          id: created.id,
          title: created.title,
          space: created.space?.key ?? space_key.trim(),
          version: created.version?.number ?? 1,
          url: resolvePageUrl(baseUrl, created.id, created._links?.webui),
        });
      } catch (err) {
        return errorResult(`Confluence create_page hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'update_page',
    'Mevcut bir Confluence sayfasını (sürüm numarasını otomatik artırarak) günceller veya sonuna ekler (write - onay gerektirir).',
    {
      page_id: z.string().describe('Güncellenecek Confluence sayfa ID'),
      content: z.string().describe('Yeni içerik veya eklenecek bölüm'),
      title: z
        .string()
        .optional()
        .describe('Yeni başlık (boş bırakılırsa mevcut sayfa başlığı korunur)'),
      format: z
        .enum(['markdown', 'storage', 'text'])
        .default('markdown')
        .describe('İçerik formatı (varsayılan: markdown)'),
      mode: z
        .enum(['replace', 'append'])
        .default('replace')
        .describe('replace: tüm içeriği değiştirir, append: mevcut sayfanın sonuna ekler'),
      version_message: z.string().optional().describe('Opsiyonel sürüm değişiklik notu'),
    },
    async ({ page_id, content, title, format, mode, version_message }) => {
      try {
        const { baseUrl, headers } = getConfluenceConfig();
        const id = page_id.trim();

        const currentRes = await onPremFetch(
          `${baseUrl}/rest/api/content/${encodeURIComponent(id)}?expand=body.storage,space,version`,
          { method: 'GET', headers },
        );
        const current = await readJsonOrThrow<ConfluencePageDetail>(
          currentRes,
          `Confluence Sayfa Okuma (${id})`,
        );

        const currentVersion = current.version?.number ?? 1;
        const newVersion = currentVersion + 1;
        const nextTitle = title?.trim() || current.title;
        const newHtml = toConfluenceStorageHtml(content, format);
        const finalStorageValue =
          mode === 'append'
            ? `${current.body?.storage?.value ?? ''}\n${newHtml}`.trim()
            : newHtml;

        const updatePayload: Record<string, unknown> = {
          id: current.id,
          type: 'page',
          title: nextTitle,
          version: {
            number: newVersion,
            ...(version_message?.trim() ? { message: version_message.trim() } : {}),
          },
          body: {
            storage: {
              value: finalStorageValue,
              representation: 'storage',
            },
          },
        };
        if (current.space?.key) {
          updatePayload.space = { key: current.space.key };
        }

        const updateRes = await onPremFetch(
          `${baseUrl}/rest/api/content/${encodeURIComponent(id)}`,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify(updatePayload),
          },
        );
        const updated = await readJsonOrThrow<ConfluencePageDetail>(
          updateRes,
          `Confluence Sayfa Güncelleme (${id})`,
        );

        return okResult({
          ok: true,
          id: updated.id,
          title: updated.title,
          space: updated.space?.key ?? current.space?.key,
          previousVersion: currentVersion,
          newVersion: updated.version?.number ?? newVersion,
          mode,
          url: resolvePageUrl(baseUrl, updated.id, updated._links?.webui),
        });
      } catch (err) {
        return errorResult(`Confluence update_page hatası: ${formatError(err)}`);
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
