import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { BrowserContext, Page } from 'playwright-core';
import {
  BrowserSessionManager,
  capturePageSnapshot,
  createBrowserServer,
  detectBrowserExecutable,
  resolveBrowserConfig,
} from '../src/browser/index.js';
import {
  appendInstanceVars,
  formatUnixTimestamp,
  parseConcourseBuildEventsSse,
  parseFlyrcToken,
} from '../src/concourse/index.js';
import { toConfluenceStorageHtml } from '../src/confluence/index.js';
import {
  buildDesktopPowerShellScript,
  buildDesktopWorkerScript,
  DESKTOP_PROTOCOL_PREFIX,
  DesktopWorkerClient,
} from '../src/desktop/index.js';
import { validateReadOnlyInfluxQL } from '../src/influxdb/index.js';
import {
  buildOutlookPowerShellScript,
  parseLocalDateInput,
} from '../src/outlook/index.js';
import {
  buildGitBashEnv,
  checkCommandSafety,
  resolveShellExecution,
} from '../src/terminal/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_DIST_ROOT = path.resolve(__dirname, '..', 'dist');

async function connectMcp(serverFolder: string, extraEnv: Record<string, string> = {}) {
  const entry = path.join(MCP_DIST_ROOT, serverFolder, 'index.js');
  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') mergedEnv[k] = v;
  }
  Object.assign(mergedEnv, extraEnv);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: mergedEnv,
    stderr: 'pipe',
  });
  const client = new Client(
    { name: 'by-assistant-test', version: '0.1.0' },
    { capabilities: {} },
  );
  await client.connect(transport);
  return client;
}

test('validateReadOnlyInfluxQL allows SELECT/SHOW and blocks mutating queries', () => {
  assert.equal(
    validateReadOnlyInfluxQL('SELECT mean(latency) FROM apigw WHERE time > now() - 1h;').ok,
    true,
  );
  assert.equal(validateReadOnlyInfluxQL('SHOW MEASUREMENTS').ok, true);

  assert.equal(validateReadOnlyInfluxQL('DROP MEASUREMENT apigw').ok, false);
  assert.equal(validateReadOnlyInfluxQL('DELETE FROM apigw').ok, false);
  assert.equal(
    validateReadOnlyInfluxQL('SELECT * FROM apigw; DROP DATABASE metrics').ok,
    false,
  );
  assert.equal(
    validateReadOnlyInfluxQL('SELECT * INTO backup FROM apigw').ok,
    false,
  );
});

test('all 11 built-in MCP servers complete stdio handshake and listTools()', async () => {
  const expected: Array<[string, string[]]> = [
    ['filesystem', ['list_directory', 'read_file', 'search_files', 'grep_content', 'write_file', 'edit_file']],
    [
      'jira',
      [
        'get_my_issues',
        'get_team_tickets',
        'search_issues',
        'get_issue',
        'get_issue_transitions',
        'list_projects',
        'get_project_meta',
        'list_boards',
        'get_board_configuration',
        'list_board_sprints',
        'get_board_issues',
        'search_users',
        'list_issue_link_types',
        'create_issue',
        'transition_issue',
        'update_issue',
        'assign_issue',
        'move_issues_to_sprint',
        'move_issues_to_backlog',
        'link_issues',
        'add_comment',
        'log_work',
      ],
    ],
    ['confluence', ['search_pages', 'get_page', 'list_spaces', 'get_page_children', 'create_page', 'update_page']],
    ['gitlab', ['search_projects', 'get_project', 'list_branches', 'get_repo_file', 'git_inspect', 'clone_project', 'git_exec']],
    [
      'concourse',
      [
        'list_instances',
        'get_info',
        'list_teams',
        'list_pipelines',
        'get_pipeline_config',
        'list_jobs',
        'list_job_builds',
        'list_recent_builds',
        'get_build_details',
        'get_build_logs',
        'list_resources',
        'get_resource_versions',
        'trigger_job',
        'abort_build',
        'set_pipeline_paused',
        'set_job_paused',
      ],
    ],
    ['opensearch', ['list_clusters', 'list_indices', 'get_index_mapping', 'search_logs', 'aggregate_logs']],
    ['influxdb', ['list_instances', 'list_databases', 'show_measurements', 'show_schema', 'query_metrics']],
    ['terminal', ['get_environment_info', 'run_command']],
    ['outlook', ['get_mailbox_info', 'list_folders', 'search_emails', 'get_email']],
    ['browser', ['list_tabs', 'select_tab', 'open_page', 'get_page_snapshot', 'get_page_text', 'take_screenshot', 'get_console_errors', 'wait_for', 'scroll', 'click', 'fill', 'select_option', 'press_key', 'batch_actions', 'close_browser']],
    ['desktop', ['list_windows', 'wait_for_window', 'inspect_window', 'capture_screenshot', 'launch_app', 'focus_window', 'click_element', 'type_text', 'send_keys', 'scroll', 'batch_actions']],
  ];

  for (const [folder, toolNames] of expected) {
    const client = await connectMcp(folder);
    try {
      const listed = await client.listTools();
      const actualNames = listed.tools.map((t) => t.name);
      for (const expectedName of toolNames) {
        assert.ok(
          actualNames.includes(expectedName),
          `${folder} MCP server missing tool: ${expectedName}`,
        );
      }
    } finally {
      await client.close();
    }
  }
});

test('filesystem MCP server performs write, read, edit, grep, and list_directory', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-fs-'));
  const client = await connectMcp('filesystem', { FS_ALLOWED_DIRS: tmpDir });

  try {
    const targetFile = path.join(tmpDir, 'routes.yaml');
    const writeRes = await client.callTool({
      name: 'write_file',
      arguments: {
        path: targetFile,
        content: 'service: payment-api\ntimeoutMs: 2000\n',
      },
    });
    assert.equal(writeRes.isError, undefined);

    const editRes = await client.callTool({
      name: 'edit_file',
      arguments: {
        path: targetFile,
        target_text: 'timeoutMs: 2000',
        replacement_text: 'timeoutMs: 5000',
      },
    });
    assert.equal(editRes.isError, undefined);

    const readRes = await client.callTool({
      name: 'read_file',
      arguments: { path: targetFile },
    });
    const readText = (readRes.content as Array<{ text: string }>)[0].text;
    assert.match(readText, /timeoutMs: 5000/);

    const grepRes = await client.callTool({
      name: 'grep_content',
      arguments: { directory: tmpDir, query: 'payment-api' },
    });
    const grepText = (grepRes.content as Array<{ text: string }>)[0].text;
    assert.match(grepText, /routes\.yaml/);

    // Ensure FS_ALLOWED_DIRS blocks reading outside tmpDir
    const outsideRes = await client.callTool({
      name: 'list_directory',
      arguments: { path: '/etc' },
    });
    assert.equal(outsideRes.isError, true);
  } finally {
    await client.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('jira, opensearch, and influxdb MCP servers execute against mock on-prem HTTP APIs', async () => {
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'POST' && url === '/rest/api/2/search') {
      res.end(
        JSON.stringify({
          total: 1,
          startAt: 0,
          maxResults: 30,
          issues: [
            {
              key: 'APIGW-42',
              id: '10042',
              fields: {
                summary: 'Payment gateway 502 spike',
                status: { name: 'Open' },
                priority: { name: 'High' },
                issuetype: { name: 'Bug' },
                project: { key: 'APIGW' },
              },
            },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url === '/rest/api/2/issue') {
      res.end(JSON.stringify({ id: '10099', key: 'APIGW-99', self: 'mock' }));
      return;
    }

    if (req.method === 'GET' && url === '/rest/api/2/issue/APIGW-42/transitions') {
      res.end(
        JSON.stringify({
          transitions: [
            { id: '21', name: 'Start Progress', to: { name: 'In Progress' } },
            { id: '31', name: 'Done', to: { name: 'Done' } },
          ],
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/rest/api/2/issue/APIGW-42/transitions?')) {
      res.end(
        JSON.stringify({
          transitions: [
            { id: '21', name: 'Start Progress', to: { name: 'In Progress', statusCategory: { name: 'In Progress' } }, fields: {} },
          ],
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/rest/api/2/issue/APIGW-42?')) {
      res.end(
        JSON.stringify({
          key: 'APIGW-42',
          id: '10042',
          fields: { summary: 'Payment gateway 502 spike', status: { name: 'Open' } },
        }),
      );
      return;
    }

    if (req.method === 'POST' && url === '/rest/api/2/issue/APIGW-42/transitions') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'PUT' && url === '/rest/api/2/issue/APIGW-42') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'GET' && url.startsWith('/rest/agile/1.0/board?')) {
      res.end(
        JSON.stringify({
          values: [{ id: 12, name: 'APIGW Kanban', type: 'kanban', location: { projectKey: 'APIGW' } }],
        }),
      );
      return;
    }

    if (req.method === 'GET' && url === '/rest/agile/1.0/board/12/configuration') {
      res.end(
        JSON.stringify({
          id: 12,
          name: 'APIGW Kanban',
          type: 'kanban',
          filter: { id: '9001' },
          columnConfig: { columns: [{ name: 'To Do', statuses: [{ id: '1' }] }] },
        }),
      );
      return;
    }

    if (req.method === 'GET' && url === '/rest/api/2/filter/9001') {
      res.end(JSON.stringify({ id: '9001', jql: 'project = APIGW AND labels = gateway' }));
      return;
    }

    if (req.method === 'POST' && url === '/rest/agile/1.0/sprint/88/issue') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'POST' && url.includes('/_search')) {
      res.end(
        JSON.stringify({
          took: 4,
          hits: {
            total: { value: 1 },
            hits: [
              {
                _index: 'apigw-logs-2026',
                _id: '1',
                _source: { status: 502, path: '/v1/pay' },
              },
            ],
          },
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/rest/api/content/555')) {
      res.end(
        JSON.stringify({
          id: '555',
          title: 'APIGW Runbook',
          space: { key: 'APIGW' },
          version: { number: 3 },
          body: { storage: { value: '<p>Mevcut icerik</p>' } },
          _links: { webui: '/display/APIGW/APIGW+Runbook' },
        }),
      );
      return;
    }

    if (req.method === 'POST' && url === '/rest/api/content') {
      res.end(
        JSON.stringify({
          id: '777',
          title: 'Yeni APIGW Notu',
          space: { key: 'APIGW' },
          version: { number: 1 },
          _links: { webui: '/display/APIGW/Yeni+APIGW+Notu' },
        }),
      );
      return;
    }

    if (req.method === 'PUT' && url === '/rest/api/content/555') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        const parsed = JSON.parse(body) as {
          title: string;
          version: { number: number };
          body: { storage: { value: string } };
        };
        assert.equal(parsed.version.number, 4);
        assert.match(parsed.body.storage.value, /Mevcut icerik/);
        assert.match(parsed.body.storage.value, /Eklenen bolum/);
        res.end(
          JSON.stringify({
            id: '555',
            title: parsed.title,
            space: { key: 'APIGW' },
            version: { number: parsed.version.number },
            _links: { webui: '/display/APIGW/APIGW+Runbook' },
          }),
        );
      });
      return;
    }

    if (req.method === 'GET' && url.startsWith('/query')) {
      res.end(
        JSON.stringify({
          results: [
            {
              statement_id: 0,
              series: [
                {
                  name: 'apigw_requests',
                  columns: ['time', 'mean'],
                  values: [['2026-12-03T18:00:00Z', 124.5]],
                },
              ],
            },
          ],
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: `Unhandled ${req.method} ${url}` }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const mockUrl = `http://127.0.0.1:${port}`;

  try {
    const jira = await connectMcp('jira', {
      JIRA_BASE_URL: mockUrl,
      JIRA_AUTH_TYPE: 'pat',
      JIRA_API_TOKEN: 'test-token',
      JIRA_TEAM_FILTER_JQL: 'project = APIGW AND status = Open',
    });
    try {
      const teamRes = await jira.callTool({ name: 'get_team_tickets', arguments: {} });
      const teamText = (teamRes.content as Array<{ text: string }>)[0].text;
      assert.match(teamText, /APIGW-42/);

      const createRes = await jira.callTool({
        name: 'create_issue',
        arguments: {
          project_key: 'APIGW',
          issue_type: 'Task',
          summary: 'Test ticket',
          description: 'Plain v2 text',
        },
      });
      const createText = (createRes.content as Array<{ text: string }>)[0].text;
      assert.match(createText, /APIGW-99/);

      const transListRes = await jira.callTool({
        name: 'get_issue_transitions',
        arguments: { issue_key: 'APIGW-42' },
      });
      const transListText = (transListRes.content as Array<{ text: string }>)[0].text;
      assert.match(transListText, /Start Progress/);

      const transExecRes = await jira.callTool({
        name: 'transition_issue',
        arguments: { issue_key: 'APIGW-42', transition_name: 'In Progress' },
      });
      const transExecText = (transExecRes.content as Array<{ text: string }>)[0].text;
      assert.match(transExecText, /"transitionId": "21"/);

      const updateRes = await jira.callTool({
        name: 'update_issue',
        arguments: { issue_key: 'APIGW-42', add_labels: ['gateway'] },
      });
      assert.equal(updateRes.isError, undefined);

      const boardsRes = await jira.callTool({
        name: 'list_boards',
        arguments: { project_key: 'APIGW' },
      });
      assert.match((boardsRes.content as Array<{ text: string }>)[0].text, /APIGW Kanban/);

      const boardCfgRes = await jira.callTool({
        name: 'get_board_configuration',
        arguments: { board_id: 12 },
      });
      assert.match(
        (boardCfgRes.content as Array<{ text: string }>)[0].text,
        /labels = gateway/,
      );

      const sprintMoveRes = await jira.callTool({
        name: 'move_issues_to_sprint',
        arguments: { sprint_id: 88, issue_keys: ['APIGW-42'] },
      });
      assert.equal(sprintMoveRes.isError, undefined);
    } finally {
      await jira.close();
    }

    const osClient = await connectMcp('opensearch', {
      OPENSEARCH_BASE_URL: mockUrl,
      OPENSEARCH_DEFAULT_INDEX: 'apigw-logs-*',
    });
    try {
      const logRes = await osClient.callTool({
        name: 'search_logs',
        arguments: { query_string: 'status:502' },
      });
      const logText = (logRes.content as Array<{ text: string }>)[0].text;
      assert.match(logText, /\/v1\/pay/);
    } finally {
      await osClient.close();
    }

    const influxClient = await connectMcp('influxdb', {
      INFLUXDB_BASE_URL: mockUrl,
      INFLUXDB_DATABASE: 'apigw_metrics',
    });
    try {
      const qRes = await influxClient.callTool({
        name: 'query_metrics',
        arguments: { query: 'SELECT mean(latency) FROM apigw_requests' },
      });
      const qText = (qRes.content as Array<{ text: string }>)[0].text;
      assert.match(qText, /124\.5/);
    } finally {
      await influxClient.close();
    }

    const storageHtml = toConfluenceStorageHtml('# Baslik\n\n- Madde **1**\n\n```\na < b & c\n```', 'markdown');
    assert.match(storageHtml, /<h1>Baslik<\/h1>/);
    assert.match(storageHtml, /<ul>\s*<li>Madde <strong>1<\/strong><\/li>\s*<\/ul>/);
    assert.match(storageHtml, /a &lt; b &amp; c/);

    const confluenceClient = await connectMcp('confluence', {
      CONFLUENCE_BASE_URL: mockUrl,
      CONFLUENCE_AUTH_TYPE: 'pat',
      CONFLUENCE_API_TOKEN: 'conf-pat',
    });
    try {
      const createdRes = await confluenceClient.callTool({
        name: 'create_page',
        arguments: {
          space_key: 'APIGW',
          title: 'Yeni APIGW Notu',
          content: '# Merhaba\n\nTest icerik',
        },
      });
      const createdText = (createdRes.content as Array<{ text: string }>)[0].text;
      assert.match(createdText, /"id": "777"/);

      const updatedRes = await confluenceClient.callTool({
        name: 'update_page',
        arguments: {
          page_id: '555',
          content: '## Eklenen bolum',
          mode: 'append',
        },
      });
      const updatedText = (updatedRes.content as Array<{ text: string }>)[0].text;
      assert.match(updatedText, /"newVersion": 4/);
    } finally {
      await confluenceClient.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('resolveShellExecution supports Windows Git Bash auto-detection, overrides, PowerShell, and CMD', () => {
  const gitBashPath = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const hasGitBash = (p: string) => p === gitBashPath;

  const winAuto = resolveShellExecution({
    command: 'ls -la',
    platform: 'win32',
    env: {},
    existsSyncFn: hasGitBash,
  });
  assert.equal(winAuto.shellKind, 'git-bash');
  assert.equal(winAuto.executable, gitBashPath);
  assert.deepEqual(winAuto.args, ['-c', 'ls -la']);
  assert.equal(winAuto.useShellOption, false);
  assert.ok(winAuto.extraPathDirs?.includes('C:\\Program Files\\Git\\usr\\bin'));

  const bashEnv = buildGitBashEnv({ PATH: 'C:\\Windows\\System32' }, gitBashPath, winAuto.extraPathDirs);
  assert.ok(bashEnv.PATH?.startsWith('C:\\Program Files\\Git\\mingw64\\bin;'));
  assert.equal(bashEnv.CHERE_INVOKING, '1');

  const customPath = 'D:\\Tools\\Git\\bin\\bash.exe';
  const winOverride = resolveShellExecution({
    command: 'pwd',
    platform: 'win32',
    env: { TERMINAL_SHELL_PATH: customPath },
    existsSyncFn: () => false,
  });
  assert.equal(winOverride.shellKind, 'git-bash');
  assert.equal(winOverride.executable, customPath);

  assert.throws(
    () =>
      resolveShellExecution({
        command: 'ls',
        shell: 'git-bash',
        platform: 'win32',
        env: {},
        existsSyncFn: () => false,
      }),
    /Git Bash/,
  );

  const ps = resolveShellExecution({
    command: 'Get-Date',
    shell: 'powershell',
    platform: 'win32',
    env: {},
  });
  assert.equal(ps.shellKind, 'powershell');
  assert.deepEqual(ps.args, ['-NoProfile', '-NonInteractive', '-Command', 'Get-Date']);

  const cmd = resolveShellExecution({
    command: 'dir',
    shell: 'cmd',
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  });
  assert.equal(cmd.shellKind, 'cmd');
  assert.deepEqual(cmd.args, ['/d', '/s', '/c', 'dir']);
});

test('terminal MCP server runs safe shell commands, reports exit codes, and blocks dangerous commands', async () => {
  assert.equal(checkCommandSafety('npm test').ok, true);
  assert.equal(checkCommandSafety('rm -rf /').ok, false);
  assert.equal(checkCommandSafety('shutdown -h now').ok, false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-term-'));
  const client = await connectMcp('terminal', { FS_ALLOWED_DIRS: tmpDir });

  try {
    const envRes = await client.callTool({
      name: 'get_environment_info',
      arguments: {},
    });
    assert.equal(envRes.isError, undefined);
    const envJson = JSON.parse((envRes.content as Array<{ text: string }>)[0].text) as {
      platform: string;
      terminalEnabled: boolean;
    };
    assert.ok(envJson.platform);
    assert.equal(envJson.terminalEnabled, true);

    const runRes = await client.callTool({
      name: 'run_command',
      arguments: { command: 'echo hello-terminal', cwd: tmpDir, shell: 'git-bash' },
    });
    assert.equal(runRes.isError, undefined);
    const runJson = JSON.parse((runRes.content as Array<{ text: string }>)[0].text) as {
      ok: boolean;
      exitCode: number;
      stdout: string;
      shellKind: string;
    };
    assert.equal(runJson.ok, true);
    assert.equal(runJson.exitCode, 0);
    assert.equal(runJson.shellKind, 'git-bash');
    assert.match(runJson.stdout, /hello-terminal/);

    const failRes = await client.callTool({
      name: 'run_command',
      arguments: { command: 'exit 7', cwd: tmpDir },
    });
    assert.equal(failRes.isError, undefined);
    const failJson = JSON.parse((failRes.content as Array<{ text: string }>)[0].text) as {
      ok: boolean;
      exitCode: number;
    };
    assert.equal(failJson.ok, false);
    assert.equal(failJson.exitCode, 7);

    const blockedRes = await client.callTool({
      name: 'run_command',
      arguments: { command: 'rm -rf /', cwd: tmpDir },
    });
    assert.equal(blockedRes.isError, true);
  } finally {
    await client.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('outlook MCP helpers parse local dates and generate strictly read-only PowerShell COM scripts', () => {
  const refNow = new Date(2026, 11, 4, 14, 56, 0); // 2026-12-04 14:56:00 local
  assert.equal(parseLocalDateInput('14:00', refNow), '2026-12-04T14:00:00');
  assert.equal(parseLocalDateInput('2026-12-04 14:30', refNow), '2026-12-04T14:30:00');
  assert.equal(parseLocalDateInput('2026-12-04T14:00:00', refNow), '2026-12-04T14:00:00');
  assert.equal(parseLocalDateInput('2026-12-04', refNow), '2026-12-04T00:00:00');
  assert.equal(parseLocalDateInput('invalid-date', refNow), null);

  for (const action of ['mailbox_info', 'list_folders', 'search_emails', 'get_email'] as const) {
    const script = buildOutlookPowerShellScript(action);
    assert.match(script, /\[System\.Text\.Encoding\]::UTF8/);
    assert.doesNotMatch(script, /\.Send\(/i);
    assert.doesNotMatch(script, /\.Delete\(/i);
    assert.doesNotMatch(script, /\.Save\(/i);
    assert.doesNotMatch(script, /\.CreateItem\(/i);
  }

  const searchScript = buildOutlookPowerShellScript('search_emails');
  assert.match(searchScript, /Sort\("\[ReceivedTime\]", \$true\)/);
  assert.match(searchScript, /\$r\.Type -ne 1/);
});

test('browser MCP helpers detect Chrome/Edge executables and resolve config', () => {
  const winChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  assert.equal(
    detectBrowserExecutable({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files' },
      existsSyncFn: (p) => p === winChrome,
    }),
    winChrome,
  );

  const winEdge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(
    detectBrowserExecutable({
      platform: 'win32',
      env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      existsSyncFn: (p) => p === winEdge,
    }),
    winEdge,
  );

  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(
    detectBrowserExecutable({
      platform: 'darwin',
      env: {},
      existsSyncFn: (p) => p === macChrome,
    }),
    macChrome,
  );

  assert.equal(
    detectBrowserExecutable({
      platform: 'win32',
      env: { BROWSER_EXECUTABLE_PATH: 'D:\\Custom\\chrome.exe' },
      existsSyncFn: () => false,
    }),
    'D:\\Custom\\chrome.exe',
  );

  const cfg = resolveBrowserConfig(
    {
      BROWSER_CDP_URL: 'http://127.0.0.1:9222',
      ALLOW_INSECURE_TLS: 'true',
      BROWSER_HEADLESS: 'true',
    },
    'darwin',
    () => false,
  );
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.cdpUrl, 'http://127.0.0.1:9222');
  assert.equal(cfg.ignoreHTTPSErrors, true);
  assert.equal(cfg.headless, true);
});

test('desktop MCP helpers generate PowerShell 5.1 & C# 5 warm worker and Win32/UIA engine scripts', () => {
  const workerScript = buildDesktopWorkerScript();
  assert.match(workerScript, /WindowsBase/);
  assert.match(workerScript, /UIAutomationClient/);
  assert.match(workerScript, /SetProcessDpiAwarenessContext/);
  assert.match(workerScript, /AttachThreadInput/);
  assert.match(workerScript, /AllowSetForegroundWindow/);
  assert.match(workerScript, /SetForegroundWindow/);
  assert.match(workerScript, /CacheRequest/);
  assert.match(workerScript, /SendKeyCombo/);
  assert.match(workerScript, /ScrollWheel/);
  assert.match(workerScript, /launch_app/);
  assert.match(workerScript, /wait_for_window/);
  assert.match(workerScript, /batch_actions/);
  assert.match(workerScript, /__BY_DESK__/);
  assert.match(workerScript, /OpenStandardInput/);
  assert.match(workerScript, /OpenStandardOutput/);
  // Ensure pure C# 5 (no `out var`)
  assert.equal(/\bout\s+var\b/.test(workerScript), false);

  for (const action of [
    'list_windows',
    'wait_for_window',
    'inspect_window',
    'launch_app',
    'focus_window',
    'click_element',
    'type_text',
    'send_keys',
    'scroll',
    'capture_screenshot',
    'batch_actions',
  ] as const) {
    const script = buildDesktopPowerShellScript(action);
    assert.match(script, /UTF8Encoding/);
    assert.match(script, /UIAutomationClient/);
    assert.match(script, /SetForegroundWindow/);
    assert.match(script, new RegExp(`Invoke-DesktopAction -action '${action}'`));
  }

  assert.match(buildDesktopPowerShellScript('click_element'), /mouse_event/);
  assert.match(buildDesktopPowerShellScript('type_text'), /Clipboard\]::SetText/);
  assert.match(buildDesktopPowerShellScript('capture_screenshot'), /CopyFromScreen/);
});

test('Concourse CI/CD helpers parse ~/.flyrc tokens, instance vars, timestamps, and SSE build logs', () => {
  const sampleFlyrc = `
targets:
  corp-prod:
    api: https://concourse.company.local/
    team: apigw
    token:
      type: Bearer
      value: tok-prod-123
  corp-dev:
    api: https://concourse-dev.company.local
    team: main
    token:
      type: Bearer
      value: tok-dev-456
`;

  const byTarget = parseFlyrcToken(sampleFlyrc, { target: 'corp-prod' });
  assert.equal(byTarget?.tokenValue, 'tok-prod-123');
  assert.equal(byTarget?.team, 'apigw');

  const byUrl = parseFlyrcToken(sampleFlyrc, {
    baseUrl: 'https://concourse-dev.company.local/',
  });
  assert.equal(byUrl?.target, 'corp-dev');
  assert.equal(byUrl?.tokenValue, 'tok-dev-456');

  const withVars = appendInstanceVars('https://concourse.local/api/v1/teams/main/pipelines/app/jobs', {
    env: 'prod',
  });
  assert.ok(withVars.includes('vars.env=%22prod%22'));

  assert.equal(formatUnixTimestamp(1733660000), '2024-12-08T12:13:20.000Z');
  assert.equal(formatUnixTimestamp(null), null);

  const sseSample = [
    'id: 0',
    'event: event',
    'data: {"event":"start-task","data":{"origin":{"id":"deploy"}}}',
    '',
    'id: 1',
    'event: event',
    'data: {"event":"log","data":{"payload":"\\u001b[32mDeploying v2.4.1 to prod\\u001b[0m\\r\\n"}}',
    '',
    'id: 2',
    'event: event',
    'data: {"event":"finish-task","data":{"exit_status":0}}',
    '',
    'id: 3',
    'event: end',
    'data: {}',
    '',
  ].join('\n');

  const parsedLogs = parseConcourseBuildEventsSse(sseSample);
  assert.equal(parsedLogs.finished, true);
  assert.match(parsedLogs.logText, /Deploying v2\.4\.1 to prod/);
  assert.match(parsedLogs.logText, /exit=0/);
});

test('Concourse MCP server authenticates via /sky/issuer/token and inspects v8.3.4 pipelines, deployments, and versions', async () => {
  let tokenRequested = false;
  const mockConcourse = http.createServer((req, res) => {
    const url = req.url ?? '';

    if (req.method === 'POST' && url === '/sky/issuer/token') {
      tokenRequested = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'sky-jwt-token', token_type: 'Bearer', expires_in: 3600 }));
      return;
    }

    if (req.headers.authorization !== 'Bearer sky-jwt-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (url === '/api/v1/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '8.3.4', worker_version: '2.5' }));
      return;
    }

    if (url === '/api/v1/teams/apigw/pipelines') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 10,
            name: 'payment-gateway',
            team_name: 'apigw',
            paused: false,
            archived: false,
            last_updated: 1733660000,
          },
        ]),
      );
      return;
    }

    if (url.startsWith('/api/v1/teams/apigw/builds')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 901,
            name: '42',
            status: 'succeeded',
            team_name: 'apigw',
            pipeline_name: 'payment-gateway',
            job_name: 'deploy-prod',
            start_time: 1733659900,
            end_time: 1733660020,
            created_by: 'berat',
          },
        ]),
      );
      return;
    }

    if (url === '/api/v1/builds/901') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 901,
          name: '42',
          status: 'succeeded',
          team_name: 'apigw',
          pipeline_name: 'payment-gateway',
          job_name: 'deploy-prod',
          start_time: 1733659900,
          end_time: 1733660020,
          created_by: 'berat',
        }),
      );
      return;
    }

    if (url === '/api/v1/builds/901/resources') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          inputs: [
            {
              name: 'app-image',
              resource: 'app-image',
              type: 'registry-image',
              version: { digest: 'sha256:abc123', tag: 'v2.4.1' },
              metadata: [{ name: 'tag', value: 'v2.4.1' }],
              first_occurrence: true,
            },
          ],
          outputs: [
            {
              name: 'prod-release',
              type: 'semver',
              version: { number: '2.4.1' },
            },
          ],
        }),
      );
      return;
    }

    if (url.startsWith('/api/v1/teams/apigw/pipelines/payment-gateway/resources/app-image/versions?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 55,
            version: { digest: 'sha256:abc123', tag: 'v2.4.1' },
            metadata: [{ name: 'tag', value: 'v2.4.1' }],
            enabled: true,
          },
        ]),
      );
      return;
    }

    if (url === '/api/v1/teams/apigw/pipelines/payment-gateway/resources/app-image/versions/55/input_to') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          { id: 901, name: '42', status: 'succeeded', pipeline_name: 'payment-gateway', job_name: 'deploy-prod', end_time: 1733660020 },
        ]),
      );
      return;
    }

    if (url === '/api/v1/teams/apigw/pipelines/payment-gateway/resources/app-image/versions/55/output_of') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }

    if (url === '/api/v1/builds/901/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: event\ndata: {"event":"log","data":{"payload":"Applied version v2.4.1 cleanly\\n"}}\n\n');
      res.write('event: end\ndata: {}\n\n');
      res.end();
      return;
    }

    if (
      req.method === 'POST' &&
      url === '/api/v1/teams/apigw/pipelines/payment-gateway/jobs/deploy-prod/builds'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 902, name: '43', status: 'started', pipeline_name: 'payment-gateway', job_name: 'deploy-prod' }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockConcourse.listen(0, '127.0.0.1', resolve));
  const addr = mockConcourse.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const client = await connectMcp('concourse', {
    CONCOURSE_BASE_URL: `http://127.0.0.1:${port}`,
    CONCOURSE_TEAM: 'apigw',
    CONCOURSE_USERNAME: 'berat',
    CONCOURSE_PASSWORD: 'secret',
  });

  try {
    const infoRes = await client.callTool({ name: 'get_info', arguments: {} });
    const infoJson = JSON.parse((infoRes.content as Array<{ text: string }>)[0].text) as {
      version: string;
      authSource: string;
    };
    assert.equal(tokenRequested, true);
    assert.equal(infoJson.version, '8.3.4');

    const recentRes = await client.callTool({
      name: 'list_recent_builds',
      arguments: { pipeline_filter: 'payment', job_filter: 'deploy-prod' },
    });
    const recentJson = JSON.parse((recentRes.content as Array<{ text: string }>)[0].text) as {
      builds: Array<{ id: number; duration_seconds: number; created_by: string }>;
    };
    assert.equal(recentJson.builds[0].id, 901);
    assert.equal(recentJson.builds[0].duration_seconds, 120);
    assert.equal(recentJson.builds[0].created_by, 'berat');

    const detailRes = await client.callTool({
      name: 'get_build_details',
      arguments: { build_id: 901 },
    });
    const detailJson = JSON.parse((detailRes.content as Array<{ text: string }>)[0].text) as {
      inputs: Array<{ name: string; version: { tag: string } }>;
      outputs: Array<{ name: string; version: { number: string } }>;
    };
    assert.equal(detailJson.inputs[0].version.tag, 'v2.4.1');
    assert.equal(detailJson.outputs[0].version.number, '2.4.1');

    const verRes = await client.callTool({
      name: 'get_resource_versions',
      arguments: {
        pipeline: 'payment-gateway',
        resource: 'app-image',
        include_builds_for_version_id: 55,
      },
    });
    const verJson = JSON.parse((verRes.content as Array<{ text: string }>)[0].text) as {
      versions: Array<{ id: number }>;
      version_usage: { input_to: Array<{ id: number; job_name: string }> };
    };
    assert.equal(verJson.versions[0].id, 55);
    assert.equal(verJson.version_usage.input_to[0].job_name, 'deploy-prod');

    const logsRes = await client.callTool({
      name: 'get_build_logs',
      arguments: { build_id: 901 },
    });
    const logsJson = JSON.parse((logsRes.content as Array<{ text: string }>)[0].text) as {
      logText: string;
    };
    assert.match(logsJson.logText, /Applied version v2\.4\.1 cleanly/);

    const trigRes = await client.callTool({
      name: 'trigger_job',
      arguments: { pipeline: 'payment-gateway', job: 'deploy-prod' },
    });
    const trigJson = JSON.parse((trigRes.content as Array<{ text: string }>)[0].text) as {
      ok: boolean;
      build: { id: number; build_number: string };
    };
    assert.equal(trigJson.ok, true);
    assert.equal(trigJson.build.id, 902);
  } finally {
    await client.close();
    await new Promise<void>((resolve) => mockConcourse.close(() => resolve()));
  }
});

test('OpenSearch, InfluxDB and Concourse MCP servers support multiple configured instances', async () => {
  const createMockHttp = (tag: string) =>
    http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.endsWith('/_search')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            took: 3,
            hits: {
              total: { value: 1 },
              hits: [{ _index: `${tag}-logs`, _id: '1', _source: { env: tag, status: 500 } }],
            },
          }),
        );
        return;
      }
      if (url.pathname === '/query') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            results: [
              {
                series: [
                  {
                    name: 'metrics',
                    columns: ['time', 'env', 'db'],
                    values: [['2026-12-16T10:00:00Z', tag, url.searchParams.get('db') ?? '']],
                  },
                ],
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === '/api/v1/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: `8.3.4-${tag}` }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

  const serverA = createMockHttp('prod');
  const serverB = createMockHttp('test');
  await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', resolve));

  const addrA = serverA.address();
  const addrB = serverB.address();
  const urlA = `http://127.0.0.1:${typeof addrA === 'object' && addrA ? addrA.port : 0}`;
  const urlB = `http://127.0.0.1:${typeof addrB === 'object' && addrB ? addrB.port : 0}`;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-multi-'));
  const osClustersFile = path.join(tmpDir, 'opensearch-clusters.json');
  await fs.writeFile(
    osClustersFile,
    JSON.stringify([
      {
        name: 'prod-apigw',
        url: urlA,
        defaultIndex: 'prod-logs-*',
        description: 'Prod API Gateway',
        default: true,
      },
      {
        name: 'test-apigw',
        url: urlB,
        defaultIndex: 'test-logs-*',
        description: 'Test API Gateway',
      },
    ]),
    'utf8',
  );

  try {
    // 1) OpenSearch via JSON file path
    const osClient = await connectMcp('opensearch', {
      OPENSEARCH_CLUSTERS: osClustersFile,
    });
    try {
      const listRes = await osClient.callTool({ name: 'list_clusters', arguments: {} });
      const listJson = JSON.parse((listRes.content as Array<{ text: string }>)[0].text) as {
        count: number;
        clusters: Array<{ name: string; isDefault: boolean }>;
      };
      assert.equal(listJson.count, 2);
      assert.equal(listJson.clusters[0].name, 'prod-apigw');
      assert.equal(listJson.clusters[0].isDefault, true);

      const prodLogs = await osClient.callTool({ name: 'search_logs', arguments: {} });
      const prodJson = JSON.parse((prodLogs.content as Array<{ text: string }>)[0].text) as {
        cluster: string;
        hits: Array<{ env: string }>;
      };
      assert.equal(prodJson.cluster, 'prod-apigw');
      assert.equal(prodJson.hits[0].env, 'prod');

      const testLogs = await osClient.callTool({
        name: 'search_logs',
        arguments: { cluster: 'test-apigw' },
      });
      const testJson = JSON.parse((testLogs.content as Array<{ text: string }>)[0].text) as {
        cluster: string;
        hits: Array<{ env: string }>;
      };
      assert.equal(testJson.cluster, 'test-apigw');
      assert.equal(testJson.hits[0].env, 'test');

      const missingCluster = await osClient.callTool({
        name: 'search_logs',
        arguments: { cluster: 'nonexistent' },
      });
      assert.equal(missingCluster.isError, true);
      assert.match(
        (missingCluster.content as Array<{ text: string }>)[0].text,
        /prod-apigw, test-apigw/,
      );
    } finally {
      await osClient.close();
    }

    // 2) InfluxDB via inline JSON list
    const influxClient = await connectMcp('influxdb', {
      INFLUXDB_INSTANCES: JSON.stringify([
        { name: 'prod-metrics', url: urlA, database: 'prod_db', default: true },
        { name: 'test-metrics', url: urlB, database: 'test_db' },
      ]),
    });
    try {
      const listRes = await influxClient.callTool({ name: 'list_instances', arguments: {} });
      const listJson = JSON.parse((listRes.content as Array<{ text: string }>)[0].text) as {
        count: number;
        instances: Array<{ name: string; defaultDatabase?: string }>;
      };
      assert.equal(listJson.count, 2);
      assert.equal(listJson.instances[1].defaultDatabase, 'test_db');

      const testRes = await influxClient.callTool({
        name: 'query_metrics',
        arguments: {
          instance: 'test-metrics',
          query: 'SELECT * FROM metrics',
        },
      });
      const testJson = JSON.parse((testRes.content as Array<{ text: string }>)[0].text) as {
        instance: string;
        database: string;
        series: Array<{ rows: Array<{ env: string; db: string }> }>;
      };
      assert.equal(testJson.instance, 'test-metrics');
      assert.equal(testJson.database, 'test_db');
      assert.equal(testJson.series[0].rows[0].env, 'test');
      assert.equal(testJson.series[0].rows[0].db, 'test_db');
    } finally {
      await influxClient.close();
    }

    // 3) Concourse via inline JSON list
    const concourseClient = await connectMcp('concourse', {
      CONCOURSE_INSTANCES: JSON.stringify([
        { name: 'prod-ci', url: urlA, team: 'apigw-prod', token: 'tok-prod', default: true },
        { name: 'test-ci', url: urlB, team: 'apigw-test', token: 'tok-test' },
      ]),
    });
    try {
      const listRes = await concourseClient.callTool({ name: 'list_instances', arguments: {} });
      const listJson = JSON.parse((listRes.content as Array<{ text: string }>)[0].text) as {
        count: number;
        instances: Array<{ name: string; defaultTeam: string }>;
      };
      assert.equal(listJson.count, 2);
      assert.equal(listJson.instances[1].defaultTeam, 'apigw-test');

      const prodInfo = await concourseClient.callTool({ name: 'get_info', arguments: {} });
      const prodJson = JSON.parse((prodInfo.content as Array<{ text: string }>)[0].text) as {
        instance: string;
        version: string;
        defaultTeam: string;
      };
      assert.equal(prodJson.instance, 'prod-ci');
      assert.equal(prodJson.version, '8.3.4-prod');
      assert.equal(prodJson.defaultTeam, 'apigw-prod');

      const testInfo = await concourseClient.callTool({
        name: 'get_info',
        arguments: { instance: 'test-ci' },
      });
      const testJson = JSON.parse((testInfo.content as Array<{ text: string }>)[0].text) as {
        instance: string;
        version: string;
        defaultTeam: string;
      };
      assert.equal(testJson.instance, 'test-ci');
      assert.equal(testJson.version, '8.3.4-test');
      assert.equal(testJson.defaultTeam, 'apigw-test');
    } finally {
      await concourseClient.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await new Promise<void>((resolve) => serverA.close(() => resolve()));
    await new Promise<void>((resolve) => serverB.close(() => resolve()));
  }
});

function createMockWorkerProcess(options?: { hangOnAction?: string }) {
  const proc = new EventEmitter() as ChildProcess & {
    exitCode: number | null;
    killed: boolean;
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
  };
  proc.exitCode = null;
  proc.killed = false;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    queueMicrotask(() => proc.emit('close', 0));
    return true;
  };

  let inBuf = '';
  proc.stdin.on('data', (chunk: Buffer) => {
    inBuf += chunk.toString('utf8');
    let nl = inBuf.indexOf('\n');
    while (nl !== -1) {
      const line = inBuf.slice(0, nl).trim();
      inBuf = inBuf.slice(nl + 1);
      nl = inBuf.indexOf('\n');
      if (!line) continue;
      const req = JSON.parse(line) as { id: string; action: string; params: Record<string, unknown> };
      if (options?.hangOnAction && req.action === options.hangOnAction) {
        // Simulate a wedged PowerShell UIA call
        continue;
      }
      proc.stdout.write('stray non-protocol stdout line\n');
      proc.stdout.write(
        `${DESKTOP_PROTOCOL_PREFIX}${JSON.stringify({
          id: req.id,
          ok: true,
          data: { echoedAction: req.action, echoedParams: req.params },
        })}\n`,
      );
    }
  });

  queueMicrotask(() => {
    proc.stdout.write('PowerShell banner noise\n');
    proc.stdout.write(`${DESKTOP_PROTOCOL_PREFIX}${JSON.stringify({ ready: true, pid: 1234 })}\n`);
  });

  return proc;
}

test('DesktopWorkerClient reuses warm worker, ignores stray stdout, recovers from timeout, and closes cleanly', async () => {
  let spawnCount = 0;
  let cleanupCount = 0;

  const client = new DesktopWorkerClient({
    startupTimeoutMs: 2_000,
    spawnFactory: async () => {
      spawnCount += 1;
      const child =
        spawnCount === 1
          ? createMockWorkerProcess({ hangOnAction: 'inspect_window' })
          : createMockWorkerProcess();
      return {
        child,
        cleanup: async () => {
          cleanupCount += 1;
        },
      };
    },
  });

  const r1 = await client.call<{ echoedAction: string }>('list_windows', {});
  const r2 = await client.call<{ echoedAction: string }>('focus_window', { hwnd: 42 });
  const r3 = await client.call<{ echoedAction: string }>('scroll', { direction: 'down' });
  assert.equal(r1.echoedAction, 'list_windows');
  assert.equal(r2.echoedAction, 'focus_window');
  assert.equal(r3.echoedAction, 'scroll');
  assert.equal(spawnCount, 1, 'warm worker must be reused across sequential calls');

  // Force timeout on wedged worker
  await assert.rejects(() => client.call('inspect_window', {}, 80), /zaman aşımına/);
  assert.equal(cleanupCount, 1);

  // Next call spawns a fresh worker transparently and succeeds
  const r4 = await client.call<{ echoedAction: string }>('inspect_window', { hwnd: 42 });
  assert.equal(r4.echoedAction, 'inspect_window');
  assert.equal(spawnCount, 2);

  await client.close();
  assert.equal(cleanupCount, 2);
});

interface FakeEl {
  tagName: string;
  textContent: string;
  disabled?: boolean;
  value?: string;
  attrs: Record<string, string>;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  style: { display: string; visibility: string; opacity: string };
  shadowRoot?: FakeRoot;
  getAttribute(name: string): string | null;
  setAttribute(name: string, val: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): FakeEl['rect'];
}

interface FakeRoot {
  querySelectorAll(sel: string): FakeEl[];
}

test('capturePageSnapshot reads before writing refs, clears stale refs, prioritizes viewport, filters, and traverses Shadow DOM', async () => {
  const opsLog: string[] = [];
  const makeEl = (
    id: string,
    tagName: string,
    textContent: string,
    top: number,
    attrs: Record<string, string> = {},
    shadowRoot?: FakeRoot,
  ): FakeEl => ({
    tagName,
    textContent,
    attrs: { ...attrs },
    rect: { left: 10, top, right: 110, bottom: top + 30, width: 100, height: 30 },
    style: { display: 'block', visibility: 'visible', opacity: '1' },
    shadowRoot,
    getAttribute(name) {
      opsLog.push(`read:attr:${id}:${name}`);
      return this.attrs[name] ?? null;
    },
    setAttribute(name, val) {
      opsLog.push(`write:set:${id}:${name}`);
      this.attrs[name] = val;
    },
    removeAttribute(name) {
      opsLog.push(`write:rm:${id}:${name}`);
      delete this.attrs[name];
    },
    getBoundingClientRect() {
      opsLog.push(`read:rect:${id}`);
      return this.rect;
    },
  });

  const shadowBtn = makeEl('shadow-save', 'BUTTON', 'Kaydet Shadow', 120);
  const shadowRoot: FakeRoot = {
    querySelectorAll(sel: string) {
      if (sel === '*') return [shadowBtn];
      if (sel === '[data-by-ref]') return shadowBtn.attrs['data-by-ref'] ? [shadowBtn] : [];
      return [shadowBtn];
    },
  };

  const offscreenBtn = makeEl('off', 'BUTTON', 'Alt Kaydet', 1200, { 'data-by-ref': 'e99' });
  const viewportBtn = makeEl('vp', 'BUTTON', 'Üst Kaydet', 50);
  const hostEl = makeEl('host', 'DIV', '', 0, {}, shadowRoot);
  const docEls = [offscreenBtn, viewportBtn, hostEl];

  const fakeDoc = {
    body: { innerText: 'Örnek sayfa içeriği' },
    querySelectorAll(sel: string) {
      if (sel === '*') return docEls;
      if (sel === '[data-by-ref]') return docEls.filter((e) => e.attrs['data-by-ref']);
      return [offscreenBtn, viewportBtn];
    },
  };

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevStyle = g.getComputedStyle;
  const prevW = g.innerWidth;
  const prevH = g.innerHeight;

  const mockPage = {
    url: () => 'https://corp.local/form',
    title: async () => 'Corp Form',
    evaluate: async (fn: (arg: unknown) => unknown, arg?: unknown) => {
      g.document = fakeDoc;
      g.innerWidth = 1280;
      g.innerHeight = 720;
      g.getComputedStyle = (el: FakeEl) => {
        opsLog.push(`read:style:${el.textContent}`);
        return el.style;
      };
      try {
        return fn(arg);
      } finally {
        if (prevDoc === undefined) delete g.document;
        else g.document = prevDoc;
        if (prevStyle === undefined) delete g.getComputedStyle;
        else g.getComputedStyle = prevStyle;
        if (prevW === undefined) delete g.innerWidth;
        else g.innerWidth = prevW;
        if (prevH === undefined) delete g.innerHeight;
        else g.innerHeight = prevH;
      }
    },
  } as unknown as Page;

  const snap = await capturePageSnapshot(mockPage, { maxElements: 10 });
  assert.equal(snap.elementCount, 3);
  assert.deepEqual(
    snap.interactiveElements.map((e) => ({ ref: e.ref, text: e.text, inViewport: e.inViewport })),
    [
      { ref: 'e1', text: 'Üst Kaydet', inViewport: true },
      { ref: 'e2', text: 'Kaydet Shadow', inViewport: true },
      { ref: 'e3', text: 'Alt Kaydet', inViewport: false },
    ],
  );
  // Stale ref cleared and replaced
  assert.equal(viewportBtn.attrs['data-by-ref'], 'e1');
  assert.equal(shadowBtn.attrs['data-by-ref'], 'e2');
  assert.equal(offscreenBtn.attrs['data-by-ref'], 'e3');

  // Verify ALL reads happen before ANY write
  const firstWriteIdx = opsLog.findIndex((op) => op.startsWith('write:'));
  const lastReadIdx = opsLog.reduce((last, op, i) => (op.startsWith('read:') ? i : last), -1);
  assert.ok(firstWriteIdx > lastReadIdx, `expected all reads before writes: ${opsLog.join(', ')}`);

  // Verify viewportOnly & filterText
  const vpOnly = await capturePageSnapshot(mockPage, { viewportOnly: true, filterText: 'shadow' });
  assert.equal(vpOnly.elementCount, 1);
  assert.equal(vpOnly.interactiveElements[0].text, 'Kaydet Shadow');
  assert.equal(offscreenBtn.attrs['data-by-ref'], undefined);
});

test('BrowserSessionManager.listTabs fetches titles concurrently and survives hanging tab', async () => {
  const mkPage = (url: string, titleFn: () => Promise<string>) =>
    ({
      url: () => url,
      isClosed: () => false,
      title: titleFn,
      on: () => {},
    }) as unknown as Page;

  const p1 = mkPage('https://a.local', () => new Promise((r) => setTimeout(() => r('Tab A'), 120)));
  const p2 = mkPage('https://b.local', () => new Promise((r) => setTimeout(() => r('Tab B'), 120)));
  const pHang = mkPage('https://hang.local', () => new Promise(() => {}));

  const mgr = new BrowserSessionManager();
  (mgr as unknown as { context: BrowserContext }).context = {
    pages: () => [p1, p2, pHang],
  } as unknown as BrowserContext;

  const started = Date.now();
  const tabs = await mgr.listTabs();
  const elapsed = Date.now() - started;

  assert.equal(tabs.length, 3);
  assert.equal(tabs[0].title, 'Tab A');
  assert.equal(tabs[1].title, 'Tab B');
  assert.equal(tabs[2].title, '');
  assert.ok(elapsed < 2_200, `expected concurrent tab listing with timeout, took ${elapsed}ms`);
});

test('createBrowserServer open_page auto-snapshot, wait_for, scroll, and batch_actions work end-to-end with mock session', async () => {
  const actionsTaken: string[] = [];
  let currentUrl = 'about:blank';

  const makeLocator = (desc: string) => ({
    first() {
      return this;
    },
    waitFor: async ({ state }: { state: string }) => {
      actionsTaken.push(`waitFor:${desc}:${state}`);
    },
    fill: async (val: string) => {
      actionsTaken.push(`fill:${desc}:${val}`);
    },
    press: async (key: string) => {
      actionsTaken.push(`press:${desc}:${key}`);
    },
    click: async () => {
      actionsTaken.push(`click:${desc}`);
    },
    dblclick: async () => {
      actionsTaken.push(`dblclick:${desc}`);
    },
    selectOption: async (spec: Record<string, string>) => {
      actionsTaken.push(`select:${desc}:${JSON.stringify(spec)}`);
      return Object.values(spec);
    },
    scrollIntoViewIfNeeded: async () => {
      actionsTaken.push(`scrollIntoView:${desc}`);
    },
  });

  const mockPage = {
    url: () => currentUrl,
    title: async () => 'Mock Portal',
    goto: async (url: string) => {
      currentUrl = url;
      actionsTaken.push(`goto:${url}`);
      return { status: () => 200 };
    },
    locator: (sel: string) => makeLocator(sel),
    getByText: (txt: string) => makeLocator(`text(${txt})`),
    keyboard: {
      press: async (key: string) => {
        actionsTaken.push(`keyboard:${key}`);
      },
    },
    waitForTimeout: async (ms: number) => {
      actionsTaken.push(`sleep:${ms}`);
    },
    waitForURL: async (pred: (u: URL) => boolean) => {
      assert.ok(pred(new URL(currentUrl)));
      actionsTaken.push(`waitForURL:${currentUrl}`);
    },
    evaluate: async (_fn: unknown, opts?: { direction?: string }) => {
      if (opts && 'direction' in opts) {
        actionsTaken.push(`scroll:${opts.direction}`);
        return { ok: true, scrollY: 700, scrollHeight: 2000, innerHeight: 800 };
      }
      return {
        elements: [{ ref: 'e1', tag: 'input', disabled: false, inViewport: true }],
        textExcerpt: 'Mock Portal İçerik',
      };
    },
  } as unknown as Page;

  const mockSession = {
    getActivePage: async () => mockPage,
    selectOrCreateTab: async () => mockPage,
    listTabs: async () => [{ index: 0, title: 'Mock Portal', url: currentUrl, active: true }],
    getErrors: () => [],
    close: async () => ({ detachedOnly: false }),
  } as unknown as BrowserSessionManager;

  const server = createBrowserServer(mockSession);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-browser-client', version: '0.1.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const openRes = await client.callTool({
      name: 'open_page',
      arguments: { url: 'https://portal.company.local/login' },
    });
    const openJson = JSON.parse((openRes.content as Array<{ text: string }>)[0].text) as {
      ok: boolean;
      elementCount: number;
      interactiveElements: Array<{ ref: string }>;
    };
    assert.equal(openJson.ok, true);
    assert.equal(openJson.elementCount, 1);
    assert.equal(openJson.interactiveElements[0].ref, 'e1');

    const waitRes = await client.callTool({
      name: 'wait_for',
      arguments: { selector: '#dashboard' },
    });
    assert.equal(JSON.parse((waitRes.content as Array<{ text: string }>)[0].text).matched, 'selector:#dashboard');

    const scrollRes = await client.callTool({
      name: 'scroll',
      arguments: { direction: 'bottom' },
    });
    assert.equal(JSON.parse((scrollRes.content as Array<{ text: string }>)[0].text).scrollY, 700);

    const batchRes = await client.callTool({
      name: 'batch_actions',
      arguments: {
        actions: [
          { action: 'fill', ref: 'e1', value: 'admin' },
          { action: 'click', text: 'Giriş' },
          { action: 'wait_for', url_contains: 'portal.company.local' },
          { action: 'press_key', key: 'Enter' },
        ],
        include_final_snapshot: true,
      },
    });
    const batchJson = JSON.parse((batchRes.content as Array<{ text: string }>)[0].text) as {
      ok: boolean;
      completedCount: number;
      snapshot: { elementCount: number };
    };
    assert.equal(batchJson.ok, true);
    assert.equal(batchJson.completedCount, 4);
    assert.equal(batchJson.snapshot.elementCount, 1);
    assert.ok(actionsTaken.includes('fill:[data-by-ref="e1"]:admin'));
    assert.ok(actionsTaken.includes('click:text(Giriş)'));
    assert.ok(actionsTaken.includes('keyboard:Enter'));
  } finally {
    await client.close();
    await server.close();
  }
});
