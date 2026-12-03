import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { normalizeBaseUrl, onPremFetch, readJsonOrThrow } from '@by-assistant/shared';
import {
  errorResult,
  formatError,
  okResult,
  requireEnvVars,
  resolveOnPremAuthHeaders,
} from '../common.js';

interface JiraIssueRaw {
  key: string;
  id: string;
  fields: {
    summary?: string;
    description?: string | null;
    status?: { name?: string };
    priority?: { name?: string };
    issuetype?: { name?: string };
    assignee?: { displayName?: string; name?: string } | null;
    reporter?: { displayName?: string; name?: string } | null;
    project?: { key?: string; name?: string };
    labels?: string[];
    created?: string;
    updated?: string;
    comment?: {
      comments?: Array<{
        id: string;
        author?: { displayName?: string; name?: string };
        body?: string;
        created?: string;
      }>;
    };
  };
}

interface JiraSearchResponse {
  total: number;
  startAt: number;
  maxResults: number;
  issues: JiraIssueRaw[];
}

function getJiraConfig() {
  const missing = requireEnvVars(['JIRA_BASE_URL'], 'On-Prem Jira');
  if (missing) {
    throw new Error(missing);
  }
  const baseUrl = normalizeBaseUrl(process.env.JIRA_BASE_URL ?? '');
  const headers = {
    ...resolveOnPremAuthHeaders('JIRA'),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  return { baseUrl, headers };
}

function summarizeIssue(issue: JiraIssueRaw, baseUrl: string) {
  return {
    key: issue.key,
    url: `${baseUrl}/browse/${issue.key}`,
    project: issue.fields.project?.key,
    type: issue.fields.issuetype?.name,
    status: issue.fields.status?.name,
    priority: issue.fields.priority?.name,
    summary: issue.fields.summary,
    assignee: issue.fields.assignee?.displayName ?? issue.fields.assignee?.name ?? 'Atanmamış',
    reporter: issue.fields.reporter?.displayName ?? issue.fields.reporter?.name,
    labels: issue.fields.labels ?? [],
    updated: issue.fields.updated,
  };
}

async function runJiraSearch(
  baseUrl: string,
  headers: Record<string, string>,
  jql: string,
  maxResults: number,
) {
  const res = await onPremFetch(`${baseUrl}/rest/api/2/search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jql,
      maxResults,
      fields: [
        'summary',
        'status',
        'priority',
        'issuetype',
        'assignee',
        'reporter',
        'project',
        'labels',
        'updated',
      ],
    }),
  });
  const data = await readJsonOrThrow<JiraSearchResponse>(res, 'Jira Arama');
  return {
    total: data.total,
    returned: data.issues.length,
    jql,
    issues: data.issues.map((item) => summarizeIssue(item, baseUrl)),
  };
}

export function createJiraServer(): McpServer {
  const server = new McpServer({
    name: 'by-assistant-jira',
    version: '0.1.0',
  });

  server.tool(
    'get_my_issues',
    'On-Prem Jira üzerinde bana atanmış kartları listeler (read).',
    {
      include_resolved: z.boolean().default(false).describe('Çözülmüş kartları da dahil et'),
      max_results: z.number().int().min(1).max(100).default(25),
    },
    async ({ include_resolved, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const jql = include_resolved
          ? 'assignee = currentUser() ORDER BY updated DESC'
          : 'assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC';
        return okResult(await runJiraSearch(baseUrl, headers, jql, max_results));
      } catch (err) {
        return errorResult(`Jira get_my_issues hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_team_tickets',
    'API Gateway takımının env ile tanımlanan JQL veya Filter ID üzerinden açılan ticketlarını getirir (read).',
    {
      extra_jql: z
        .string()
        .optional()
        .describe('Ana takım filtresine AND ile eklenecek ek JQL koşulu (örn: status != Closed)'),
      max_results: z.number().int().min(1).max(100).default(30),
    },
    async ({ extra_jql, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const envJql = (process.env.JIRA_TEAM_FILTER_JQL ?? '').trim();
        const envFilterId = (process.env.JIRA_TEAM_FILTER_ID ?? '').trim();

        let baseJql = envJql;
        if (!baseJql && envFilterId) {
          const filterRes = await onPremFetch(
            `${baseUrl}/rest/api/2/filter/${encodeURIComponent(envFilterId)}`,
            { method: 'GET', headers },
          );
          const filterData = await readJsonOrThrow<{ jql?: string }>(filterRes, 'Jira Filter');
          baseJql = filterData.jql?.trim() || `filter = ${envFilterId}`;
        }

        if (!baseJql) {
          return errorResult(
            'Takım ticket filtresi tanımlı değil. .env içinde JIRA_TEAM_FILTER_JQL veya JIRA_TEAM_FILTER_ID ayarlayın.',
          );
        }

        let finalJql = baseJql;
        if (extra_jql?.trim()) {
          // Strip trailing ORDER BY from baseJql before combining if present
          const orderMatch = /\s+ORDER\s+BY\s+[\s\S]+$/i.exec(baseJql);
          if (orderMatch) {
            const core = baseJql.slice(0, orderMatch.index);
            finalJql = `(${core}) AND (${extra_jql.trim()})${orderMatch[0]}`;
          } else {
            finalJql = `(${baseJql}) AND (${extra_jql.trim()})`;
          }
        }

        return okResult(await runJiraSearch(baseUrl, headers, finalJql, max_results));
      } catch (err) {
        return errorResult(`Jira get_team_tickets hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'search_issues',
    'On-Prem Jira üzerinde serbest JQL sorgusu çalıştırır (read).',
    {
      jql: z.string().describe('Jira JQL sorgusu (örn: project = APIGW AND status = Open)'),
      max_results: z.number().int().min(1).max(100).default(25),
    },
    async ({ jql, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        return okResult(await runJiraSearch(baseUrl, headers, jql, max_results));
      } catch (err) {
        return errorResult(`Jira search_issues hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_issue',
    'Belirli bir Jira kartının tam açıklamasını ve yorumlarını getirir (read).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
    },
    async ({ issue_key }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(issue_key.trim())}`,
          { method: 'GET', headers },
        );
        const issue = await readJsonOrThrow<JiraIssueRaw>(res, `Jira ${issue_key}`);
        const comments = (issue.fields.comment?.comments ?? []).map((c) => ({
          id: c.id,
          author: c.author?.displayName ?? c.author?.name,
          created: c.created,
          body: c.body,
        }));

        return okResult({
          ...summarizeIssue(issue, baseUrl),
          created: issue.fields.created,
          description: issue.fields.description ?? '',
          comments,
        });
      } catch (err) {
        return errorResult(`Jira get_issue hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_projects',
    'Jira üzerindeki erişilebilir projeleri ve key eşleşmelerini listeler (read).',
    {},
    async () => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(`${baseUrl}/rest/api/2/project`, {
          method: 'GET',
          headers,
        });
        const projects = await readJsonOrThrow<
          Array<{ id: string; key: string; name: string; projectTypeKey?: string }>
        >(res, 'Jira Projeleri');
        return okResult({
          count: projects.length,
          projects: projects.map((p) => ({
            key: p.key,
            name: p.name,
            type: p.projectTypeKey,
          })),
        });
      } catch (err) {
        return errorResult(`Jira list_projects hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'create_issue',
    'On-Prem Jira üzerinde yeni bir kart (issue) açar (write).',
    {
      project_key: z.string().describe('Proje anahtarı (örn: APIGW)'),
      issue_type: z.string().default('Task').describe('Kart tipi (Task, Bug, Story vb.)'),
      summary: z.string().describe('Kart başlığı'),
      description: z.string().default('').describe('Kart açıklaması (düz metin / Jira wiki formatı)'),
      priority: z.string().optional().describe('Öncelik adı (örn: High, Medium)'),
      labels: z.array(z.string()).optional().describe('Etiket listesi'),
      assignee_username: z
        .string()
        .optional()
        .describe('Atanacak kullanıcı adı (On-Prem Jira username)'),
    },
    async ({
      project_key,
      issue_type,
      summary,
      description,
      priority,
      labels,
      assignee_username,
    }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const fields: Record<string, unknown> = {
          project: { key: project_key.trim() },
          issuetype: { name: issue_type.trim() },
          summary: summary.trim(),
          description,
        };
        if (priority?.trim()) {
          fields.priority = { name: priority.trim() };
        }
        if (labels && labels.length > 0) {
          fields.labels = labels;
        }
        if (assignee_username?.trim()) {
          fields.assignee = { name: assignee_username.trim() };
        }

        const res = await onPremFetch(`${baseUrl}/rest/api/2/issue`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ fields }),
        });
        const created = await readJsonOrThrow<{ id: string; key: string; self: string }>(
          res,
          'Jira Kart Oluşturma',
        );
        return okResult({
          ok: true,
          key: created.key,
          url: `${baseUrl}/browse/${created.key}`,
        });
      } catch (err) {
        return errorResult(`Jira create_issue hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'add_comment',
    'Mevcut bir Jira kartına yorum ekler (write).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
      body: z.string().describe('Eklenecek yorum metni'),
    },
    async ({ issue_key, body }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(issue_key.trim())}/comment`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ body }),
          },
        );
        const created = await readJsonOrThrow<{ id: string; created?: string }>(
          res,
          `Jira Yorum (${issue_key})`,
        );
        return okResult({
          ok: true,
          issue_key: issue_key.trim(),
          comment_id: created.id,
          url: `${baseUrl}/browse/${issue_key.trim()}`,
        });
      } catch (err) {
        return errorResult(`Jira add_comment hatası: ${formatError(err)}`);
      }
    },
  );

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const server = createJiraServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
