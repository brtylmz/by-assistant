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
    status?: { id?: string; name?: string; statusCategory?: { name?: string } };
    resolution?: { name?: string } | null;
    priority?: { name?: string };
    issuetype?: { name?: string };
    assignee?: { displayName?: string; name?: string } | null;
    reporter?: { displayName?: string; name?: string } | null;
    project?: { key?: string; name?: string };
    labels?: string[];
    components?: Array<{ id?: string; name: string }>;
    fixVersions?: Array<{ id?: string; name: string }>;
    parent?: { key: string; fields?: { summary?: string } };
    subtasks?: Array<{
      key: string;
      fields?: { summary?: string; status?: { name?: string } };
    }>;
    issuelinks?: Array<{
      id?: string;
      type?: { name?: string; inward?: string; outward?: string };
      inwardIssue?: { key: string; fields?: { summary?: string; status?: { name?: string } } };
      outwardIssue?: { key: string; fields?: { summary?: string; status?: { name?: string } } };
    }>;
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

interface JiraTransitionRaw {
  id: string;
  name: string;
  to?: { id?: string; name?: string; statusCategory?: { name?: string } };
  hasScreen?: boolean;
  fields?: Record<
    string,
    { required?: boolean; name?: string; schema?: { type?: string } }
  >;
}

interface JiraBoardRaw {
  id: number;
  name: string;
  type?: string;
  location?: {
    projectId?: number;
    projectKey?: string;
    projectName?: string;
  };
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
    components: (issue.fields.components ?? []).map((c) => c.name),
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
        'components',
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

  // ===========================================================================
  // READ TOOLS
  // ===========================================================================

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
    'Belirli bir Jira kartının tam açıklamasını, bileşenlerini, alt görevlerini, bağlantılarını ve yorumlarını getirir (read).',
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

        const links = (issue.fields.issuelinks ?? []).map((l) => ({
          type: l.type?.name,
          direction: l.outwardIssue ? 'outward' : 'inward',
          relation: l.outwardIssue ? l.type?.outward : l.type?.inward,
          targetKey: l.outwardIssue?.key ?? l.inwardIssue?.key,
          targetSummary:
            l.outwardIssue?.fields?.summary ?? l.inwardIssue?.fields?.summary,
          targetStatus:
            l.outwardIssue?.fields?.status?.name ?? l.inwardIssue?.fields?.status?.name,
        }));

        return okResult({
          ...summarizeIssue(issue, baseUrl),
          resolution: issue.fields.resolution?.name ?? null,
          fixVersions: (issue.fields.fixVersions ?? []).map((v) => v.name),
          parent: issue.fields.parent
            ? { key: issue.fields.parent.key, summary: issue.fields.parent.fields?.summary }
            : undefined,
          subtasks: (issue.fields.subtasks ?? []).map((s) => ({
            key: s.key,
            summary: s.fields?.summary,
            status: s.fields?.status?.name,
          })),
          links,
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
    'get_issue_transitions',
    'Bir Jira kartının mevcut durumunu ve geçebileceği tüm workflow adımlarını (transition id, ad, hedef statü, zorunlu alanlar) getirir (read).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
    },
    async ({ issue_key }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = issue_key.trim();
        const [issueRes, transRes] = await Promise.all([
          onPremFetch(`${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}?fields=status,summary`, {
            method: 'GET',
            headers,
          }),
          onPremFetch(
            `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`,
            { method: 'GET', headers },
          ),
        ]);

        const issueData = await readJsonOrThrow<JiraIssueRaw>(issueRes, `Jira ${key}`);
        const transData = await readJsonOrThrow<{ transitions: JiraTransitionRaw[] }>(
          transRes,
          `Jira Workflow (${key})`,
        );

        return okResult({
          issueKey: key,
          summary: issueData.fields?.summary,
          currentStatus: issueData.fields?.status?.name,
          transitions: (transData.transitions ?? []).map((t) => ({
            id: t.id,
            name: t.name,
            toStatus: t.to?.name,
            toCategory: t.to?.statusCategory?.name,
            hasScreen: Boolean(t.hasScreen),
            requiredFields: Object.entries(t.fields ?? {})
              .filter(([, meta]) => Boolean(meta.required))
              .map(([fieldKey, meta]) => ({
                key: fieldKey,
                name: meta.name ?? fieldKey,
                type: meta.schema?.type,
              })),
          })),
        });
      } catch (err) {
        return errorResult(`Jira get_issue_transitions hatası: ${formatError(err)}`);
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
    'get_project_meta',
    'Bir Jira projesinin tüm issue tiplerindeki workflow statülerini ve bileşenlerini (components) listeler (read).',
    {
      project_key: z.string().describe('Proje anahtarı (örn: APIGW)'),
    },
    async ({ project_key }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = encodeURIComponent(project_key.trim());
        const [statusesRes, compRes] = await Promise.all([
          onPremFetch(`${baseUrl}/rest/api/2/project/${key}/statuses`, {
            method: 'GET',
            headers,
          }),
          onPremFetch(`${baseUrl}/rest/api/2/project/${key}/components`, {
            method: 'GET',
            headers,
          }).catch(() => null),
        ]);

        const issueTypes = await readJsonOrThrow<
          Array<{
            name: string;
            statuses?: Array<{ id: string; name: string; statusCategory?: { name?: string } }>;
          }>
        >(statusesRes, `Jira Proje Statüleri (${project_key})`);

        const components = compRes && compRes.ok
          ? ((await compRes.json()) as Array<{ id: string; name: string; description?: string }>)
          : [];

        return okResult({
          projectKey: project_key.trim(),
          workflowsByIssueType: issueTypes.map((it) => ({
            issueType: it.name,
            statuses: (it.statuses ?? []).map((s) => ({
              id: s.id,
              name: s.name,
              category: s.statusCategory?.name,
            })),
          })),
          components: components.map((c) => ({
            id: c.id,
            name: c.name,
            description: c.description,
          })),
        });
      } catch (err) {
        return errorResult(`Jira get_project_meta hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_boards',
    'Jira Agile boardlarını (Scrum / Kanban) isim veya proje anahtarıyla listeler (read).',
    {
      name: z.string().optional().describe('Board adında geçecek filtre'),
      project_key: z.string().optional().describe('Proje anahtarı (örn: APIGW)'),
      type: z.enum(['scrum', 'kanban']).optional().describe('Board tipi filtresi'),
      max_results: z.number().int().min(1).max(100).default(50),
    },
    async ({ name, project_key, type, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const params = new URLSearchParams({ maxResults: String(max_results) });
        if (name?.trim()) params.set('name', name.trim());
        if (project_key?.trim()) params.set('projectKeyOrId', project_key.trim());
        if (type) params.set('type', type);

        const res = await onPremFetch(
          `${baseUrl}/rest/agile/1.0/board?${params.toString()}`,
          { method: 'GET', headers },
        );
        const data = await readJsonOrThrow<{
          total?: number;
          values: JiraBoardRaw[];
        }>(res, 'Jira Board Listesi');

        return okResult({
          count: data.values?.length ?? 0,
          boards: (data.values ?? []).map((b) => ({
            id: b.id,
            name: b.name,
            type: b.type,
            projectKey: b.location?.projectKey,
            projectName: b.location?.projectName,
          })),
        });
      } catch (err) {
        return errorResult(`Jira list_boards hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_board_configuration',
    'Bir Jira boardunun sütunlarını, statü eşleşmelerini ve filtre JQL ini getirir (bir kartın o boardda görünmesi için hangi statü/etiket gerektiğini anlamak için) (read).',
    {
      board_id: z.number().int().describe('list_boards ile alınan board ID'),
    },
    async ({ board_id }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(
          `${baseUrl}/rest/agile/1.0/board/${board_id}/configuration`,
          { method: 'GET', headers },
        );
        const cfg = await readJsonOrThrow<{
          id: number;
          name: string;
          type?: string;
          filter?: { id?: string };
          columnConfig?: {
            columns?: Array<{
              name: string;
              statuses?: Array<{ id: string }>;
            }>;
          };
        }>(res, `Jira Board Config (${board_id})`);

        let filterJql: string | undefined;
        if (cfg.filter?.id) {
          const fRes = await onPremFetch(
            `${baseUrl}/rest/api/2/filter/${encodeURIComponent(cfg.filter.id)}`,
            { method: 'GET', headers },
          ).catch(() => null);
          if (fRes && fRes.ok) {
            const fData = (await fRes.json()) as { jql?: string };
            filterJql = fData.jql;
          }
        }

        return okResult({
          id: cfg.id,
          name: cfg.name,
          type: cfg.type,
          filterId: cfg.filter?.id,
          filterJql,
          columns: (cfg.columnConfig?.columns ?? []).map((col) => ({
            name: col.name,
            statusIds: (col.statuses ?? []).map((s) => s.id),
          })),
        });
      } catch (err) {
        return errorResult(`Jira get_board_configuration hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_board_sprints',
    'Bir Scrum boardundaki aktif, gelecek veya kapalı sprintleri listeler (read).',
    {
      board_id: z.number().int().describe('Board ID'),
      state: z
        .enum(['active', 'future', 'closed'])
        .optional()
        .describe('Sprint durumu filtresi (boşsa tümü)'),
      max_results: z.number().int().min(1).max(100).default(30),
    },
    async ({ board_id, state, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const params = new URLSearchParams({ maxResults: String(max_results) });
        if (state) params.set('state', state);

        const res = await onPremFetch(
          `${baseUrl}/rest/agile/1.0/board/${board_id}/sprint?${params.toString()}`,
          { method: 'GET', headers },
        );
        const data = await readJsonOrThrow<{
          values: Array<{
            id: number;
            name: string;
            state: string;
            startDate?: string;
            endDate?: string;
            goal?: string;
          }>;
        }>(res, `Jira Board Sprintleri (${board_id})`);

        return okResult({
          boardId: board_id,
          count: data.values?.length ?? 0,
          sprints: data.values ?? [],
        });
      } catch (err) {
        return errorResult(`Jira list_board_sprints hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'get_board_issues',
    'Belirtilen boarddaki (veya sadece backlogundaki) kartları listeler (read).',
    {
      board_id: z.number().int().describe('Board ID'),
      backlog_only: z.boolean().default(false).describe('true ise sadece backlog kartlarını getirir'),
      jql: z.string().optional().describe('Opsiyonel ek JQL filtresi'),
      max_results: z.number().int().min(1).max(100).default(40),
    },
    async ({ board_id, backlog_only, jql, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const params = new URLSearchParams({
          maxResults: String(max_results),
          fields: 'summary,status,priority,issuetype,assignee,project,labels,components,updated',
        });
        if (jql?.trim()) params.set('jql', jql.trim());

        const segment = backlog_only ? 'backlog' : 'issue';
        const res = await onPremFetch(
          `${baseUrl}/rest/agile/1.0/board/${board_id}/${segment}?${params.toString()}`,
          { method: 'GET', headers },
        );
        const data = await readJsonOrThrow<JiraSearchResponse>(
          res,
          `Jira Board Kartları (${board_id})`,
        );

        return okResult({
          boardId: board_id,
          backlogOnly: backlog_only,
          total: data.total,
          returned: data.issues?.length ?? 0,
          issues: (data.issues ?? []).map((item) => summarizeIssue(item, baseUrl)),
        });
      } catch (err) {
        return errorResult(`Jira get_board_issues hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'search_users',
    'On-Prem Jira üzerinde kullanıcı adına/e-postasına göre kullanıcı arar (kart atama için doğru username bulmak amacıyla) (read).',
    {
      query: z.string().describe('Ad, soyad, username veya e-posta parçası'),
      max_results: z.number().int().min(1).max(50).default(15),
    },
    async ({ query, max_results }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/user/search?username=${encodeURIComponent(query.trim())}&maxResults=${max_results}`,
          { method: 'GET', headers },
        );
        const users = await readJsonOrThrow<
          Array<{
            name: string;
            key?: string;
            displayName?: string;
            emailAddress?: string;
            active?: boolean;
          }>
        >(res, 'Jira Kullanıcı Arama');

        return okResult({
          count: users.length,
          users: users.map((u) => ({
            username: u.name,
            displayName: u.displayName,
            email: u.emailAddress,
            active: u.active,
          })),
        });
      } catch (err) {
        return errorResult(`Jira search_users hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'list_issue_link_types',
    'Jira üzerindeki kart bağlama tiplerini (Blocks, Relates, Duplicate vb.) listeler (read).',
    {},
    async () => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const res = await onPremFetch(`${baseUrl}/rest/api/2/issueLinkType`, {
          method: 'GET',
          headers,
        });
        const data = await readJsonOrThrow<{
          issueLinkTypes: Array<{
            id: string;
            name: string;
            inward: string;
            outward: string;
          }>;
        }>(res, 'Jira Link Tipleri');
        return okResult({ linkTypes: data.issueLinkTypes ?? [] });
      } catch (err) {
        return errorResult(`Jira list_issue_link_types hatası: ${formatError(err)}`);
      }
    },
  );

  // ===========================================================================
  // WRITE TOOLS
  // ===========================================================================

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
      components: z.array(z.string()).optional().describe('Bileşen (component) adları'),
      assignee_username: z
        .string()
        .optional()
        .describe('Atanacak kullanıcı adı (On-Prem Jira username)'),
      custom_fields: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Opsiyonel ek alanlar (örn: {"customfield_10100": "TeamA"})'),
    },
    async ({
      project_key,
      issue_type,
      summary,
      description,
      priority,
      labels,
      components,
      assignee_username,
      custom_fields,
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
        if (components && components.length > 0) {
          fields.components = components.map((name) => ({ name }));
        }
        if (assignee_username?.trim()) {
          fields.assignee = { name: assignee_username.trim() };
        }
        if (custom_fields) {
          Object.assign(fields, custom_fields);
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
    'transition_issue',
    'Bir Jira kartının workflow statüsünü değiştirir (transition_id veya transition_name/hedef statü adıyla) (write).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
      transition_id: z.string().optional().describe('get_issue_transitions ile alınan transition ID'),
      transition_name: z
        .string()
        .optional()
        .describe('Geçiş adı veya hedef statü adı (örn: In Progress, Done, Review)'),
      comment: z.string().optional().describe('Geçiş sırasında eklenecek yorum'),
      resolution: z.string().optional().describe('Kapanışta gerekiyorsa resolution adı (örn: Done, Fixed)'),
      fields: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Geçiş ekranında zorunlu ek alanlar varsa'),
    },
    async ({ issue_key, transition_id, transition_name, comment, resolution, fields }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = issue_key.trim();

        let targetId = transition_id?.trim() ?? '';
        let resolvedMeta: JiraTransitionRaw | undefined;

        const listRes = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}/transitions`,
          { method: 'GET', headers },
        );
        const listData = await readJsonOrThrow<{ transitions: JiraTransitionRaw[] }>(
          listRes,
          `Jira Transitions (${key})`,
        );
        const transitions = listData.transitions ?? [];

        if (targetId) {
          resolvedMeta = transitions.find((t) => t.id === targetId);
        } else if (transition_name?.trim()) {
          const wanted = transition_name.trim().toLowerCase();
          resolvedMeta =
            transitions.find((t) => t.name.toLowerCase() === wanted) ??
            transitions.find((t) => (t.to?.name ?? '').toLowerCase() === wanted) ??
            transitions.find(
              (t) =>
                t.name.toLowerCase().includes(wanted) ||
                (t.to?.name ?? '').toLowerCase().includes(wanted),
            );
          if (!resolvedMeta) {
            return errorResult(
              `"${transition_name}" ile eşleşen workflow adımı bulunamadı. Mevcut adımlar: ${transitions.map((t) => `${t.name} (-> ${t.to?.name ?? '?'}) [id=${t.id}]`).join(', ')}`,
            );
          }
          targetId = resolvedMeta.id;
        } else {
          return errorResult('transition_id veya transition_name parametrelerinden biri verilmelidir.');
        }

        const body: Record<string, unknown> = {
          transition: { id: targetId },
        };
        const mergedFields: Record<string, unknown> = { ...(fields ?? {}) };
        if (resolution?.trim()) {
          mergedFields.resolution = { name: resolution.trim() };
        }
        if (Object.keys(mergedFields).length > 0) {
          body.fields = mergedFields;
        }
        if (comment?.trim()) {
          body.update = {
            comment: [{ add: { body: comment.trim() } }],
          };
        }

        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}/transitions`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
        );
        await readJsonOrThrow(res, `Jira Transition (${key})`);

        return okResult({
          ok: true,
          issueKey: key,
          transitionId: targetId,
          transitionName: resolvedMeta?.name,
          toStatus: resolvedMeta?.to?.name,
          url: `${baseUrl}/browse/${key}`,
        });
      } catch (err) {
        return errorResult(`Jira transition_issue hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'update_issue',
    'Bir Jira kartının başlık, açıklama, öncelik, etiket, bileşen, atanan kişi veya özel (board filtresi vb.) alanlarını günceller (write).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
      summary: z.string().optional(),
      description: z.string().optional(),
      priority: z.string().optional(),
      labels: z.array(z.string()).optional().describe('Tüm etiketleri bu listeyle değiştirir'),
      add_labels: z.array(z.string()).optional().describe('Mevcut etiketlere yenilerini ekler'),
      remove_labels: z.array(z.string()).optional().describe('Mevcut etiketlerden çıkarır'),
      components: z.array(z.string()).optional().describe('Bileşen adları (örn: ["API-Gateway"])'),
      assignee_username: z
        .string()
        .nullable()
        .optional()
        .describe('Atanacak username (boş string veya null atamayı kaldırır)'),
      custom_fields: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Özel alanlar (örn: {"customfield_10100": "NewBoardTeam"})'),
    },
    async ({
      issue_key,
      summary,
      description,
      priority,
      labels,
      add_labels,
      remove_labels,
      components,
      assignee_username,
      custom_fields,
    }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = issue_key.trim();

        const fields: Record<string, unknown> = {};
        const update: Record<string, unknown> = {};

        if (summary !== undefined) fields.summary = summary.trim();
        if (description !== undefined) fields.description = description;
        if (priority !== undefined) fields.priority = { name: priority.trim() };
        if (labels !== undefined) fields.labels = labels;
        if (components !== undefined) {
          fields.components = components.map((name) => ({ name }));
        }
        if (assignee_username !== undefined) {
          fields.assignee = assignee_username ? { name: assignee_username.trim() } : null;
        }
        if (custom_fields) {
          Object.assign(fields, custom_fields);
        }

        const labelOps: Array<{ add?: string; remove?: string }> = [];
        for (const l of add_labels ?? []) {
          if (l.trim()) labelOps.push({ add: l.trim() });
        }
        for (const l of remove_labels ?? []) {
          if (l.trim()) labelOps.push({ remove: l.trim() });
        }
        if (labelOps.length > 0 && labels === undefined) {
          update.labels = labelOps;
        }

        if (Object.keys(fields).length === 0 && Object.keys(update).length === 0) {
          return errorResult('Güncellenecek en az bir alan belirtilmelidir.');
        }

        const payload: Record<string, unknown> = {};
        if (Object.keys(fields).length > 0) payload.fields = fields;
        if (Object.keys(update).length > 0) payload.update = update;

        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}`,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify(payload),
          },
        );
        await readJsonOrThrow(res, `Jira Kart Güncelleme (${key})`);

        return okResult({
          ok: true,
          issueKey: key,
          updatedFields: Object.keys(fields),
          updatedOperations: Object.keys(update),
          url: `${baseUrl}/browse/${key}`,
        });
      } catch (err) {
        return errorResult(`Jira update_issue hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'assign_issue',
    'Bir Jira kartını belirtilen kullanıcıya atar veya atamasını kaldırır (write).',
    {
      issue_key: z.string().describe('Jira kart anahtarı'),
      username: z
        .string()
        .nullable()
        .describe('On-Prem Jira username (atamayı kaldırmak için null veya boş string)'),
    },
    async ({ issue_key, username }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = issue_key.trim();
        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}/assignee`,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({ name: username?.trim() ? username.trim() : null }),
          },
        );
        await readJsonOrThrow(res, `Jira Atama (${key})`);
        return okResult({
          ok: true,
          issueKey: key,
          assignee: username?.trim() || null,
          url: `${baseUrl}/browse/${key}`,
        });
      } catch (err) {
        return errorResult(`Jira assign_issue hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'move_issues_to_sprint',
    'Bir veya birden fazla Jira kartını belirtilen sprinte taşır (write).',
    {
      sprint_id: z.number().int().describe('list_board_sprints ile alınan hedef sprint ID'),
      issue_keys: z.array(z.string()).min(1).describe('Taşınacak kart anahtarları (örn: ["APIGW-123"])'),
    },
    async ({ sprint_id, issue_keys }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const keys = issue_keys.map((k) => k.trim()).filter(Boolean);
        const res = await onPremFetch(
          `${baseUrl}/rest/agile/1.0/sprint/${sprint_id}/issue`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ issues: keys }),
          },
        );
        await readJsonOrThrow(res, `Jira Sprint Taşıma (${sprint_id})`);
        return okResult({ ok: true, sprintId: sprint_id, movedIssues: keys });
      } catch (err) {
        return errorResult(`Jira move_issues_to_sprint hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'move_issues_to_backlog',
    'Bir veya birden fazla Jira kartını sprintten çıkarıp board backloguna taşır (write).',
    {
      issue_keys: z.array(z.string()).min(1).describe('Backloga taşınacak kart anahtarları'),
      board_id: z.number().int().optional().describe('Opsiyonel hedef board ID'),
    },
    async ({ issue_keys, board_id }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const keys = issue_keys.map((k) => k.trim()).filter(Boolean);
        const endpoint =
          typeof board_id === 'number'
            ? `${baseUrl}/rest/agile/1.0/backlog/${board_id}/issue`
            : `${baseUrl}/rest/agile/1.0/backlog/issue`;
        const res = await onPremFetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({ issues: keys }),
        });
        await readJsonOrThrow(res, 'Jira Backlog Taşıma');
        return okResult({ ok: true, boardId: board_id, movedIssues: keys });
      } catch (err) {
        return errorResult(`Jira move_issues_to_backlog hatası: ${formatError(err)}`);
      }
    },
  );

  server.tool(
    'link_issues',
    'İki Jira kartı arasında ilişki/bağlantı kurar (Blocks, Relates vb.) (write).',
    {
      link_type: z.string().describe('list_issue_link_types ile görülen bağlantı tipi adı (örn: Relates, Blocks)'),
      inward_issue_key: z.string().describe('Kaynak/bağlanan kart (örn: APIGW-10)'),
      outward_issue_key: z.string().describe('Hedef kart (örn: APIGW-20)'),
      comment: z.string().optional(),
    },
    async ({ link_type, inward_issue_key, outward_issue_key, comment }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const payload: Record<string, unknown> = {
          type: { name: link_type.trim() },
          inwardIssue: { key: inward_issue_key.trim() },
          outwardIssue: { key: outward_issue_key.trim() },
        };
        if (comment?.trim()) {
          payload.comment = { body: comment.trim() };
        }
        const res = await onPremFetch(`${baseUrl}/rest/api/2/issueLink`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        await readJsonOrThrow(res, 'Jira Kart Bağlama');
        return okResult({
          ok: true,
          linkType: link_type.trim(),
          inward: inward_issue_key.trim(),
          outward: outward_issue_key.trim(),
        });
      } catch (err) {
        return errorResult(`Jira link_issues hatası: ${formatError(err)}`);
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

  server.tool(
    'log_work',
    'Bir Jira kartına harcanan süreyi (worklog) işler (write).',
    {
      issue_key: z.string().describe('Jira kart anahtarı (örn: APIGW-123)'),
      time_spent: z.string().describe('Harcanan süre (Jira formatı: 30m, 1h 30m, 2d)'),
      comment: z.string().optional().describe('Çalışma açıklaması'),
    },
    async ({ issue_key, time_spent, comment }) => {
      try {
        const { baseUrl, headers } = getJiraConfig();
        const key = issue_key.trim();
        const payload: Record<string, unknown> = {
          timeSpent: time_spent.trim(),
        };
        if (comment?.trim()) {
          payload.comment = comment.trim();
        }
        const res = await onPremFetch(
          `${baseUrl}/rest/api/2/issue/${encodeURIComponent(key)}/worklog`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
          },
        );
        const created = await readJsonOrThrow<{ id?: string; timeSpent?: string }>(
          res,
          `Jira Worklog (${key})`,
        );
        return okResult({
          ok: true,
          issueKey: key,
          worklogId: created.id,
          timeSpent: created.timeSpent ?? time_spent.trim(),
          url: `${baseUrl}/browse/${key}`,
        });
      } catch (err) {
        return errorResult(`Jira log_work hatası: ${formatError(err)}`);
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
