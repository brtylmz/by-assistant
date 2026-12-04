import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  detectBrowserExecutable,
  resolveBrowserConfig,
} from '../src/browser/index.js';
import { toConfluenceStorageHtml } from '../src/confluence/index.js';
import { buildDesktopPowerShellScript } from '../src/desktop/index.js';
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

test('all 10 built-in MCP servers complete stdio handshake and listTools()', async () => {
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
    ['opensearch', ['list_indices', 'get_index_mapping', 'search_logs', 'aggregate_logs']],
    ['influxdb', ['list_databases', 'show_measurements', 'show_schema', 'query_metrics']],
    ['terminal', ['get_environment_info', 'run_command']],
    ['outlook', ['get_mailbox_info', 'list_folders', 'search_emails', 'get_email']],
    ['browser', ['list_tabs', 'select_tab', 'open_page', 'get_page_snapshot', 'get_page_text', 'take_screenshot', 'get_console_errors', 'click', 'fill', 'select_option', 'press_key', 'close_browser']],
    ['desktop', ['list_windows', 'inspect_window', 'capture_screenshot', 'focus_window', 'click_element', 'type_text', 'send_keys']],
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

test('desktop MCP helpers generate Windows UI Automation & Win32 PowerShell scripts', () => {
  for (const action of [
    'list_windows',
    'inspect_window',
    'focus_window',
    'click_element',
    'type_text',
    'send_keys',
    'capture_screenshot',
  ] as const) {
    const script = buildDesktopPowerShellScript(action);
    assert.match(script, /\[System\.Text\.Encoding\]::UTF8/);
    assert.match(script, /UIAutomationClient/);
    assert.match(script, /SetForegroundWindow/);
  }

  assert.match(buildDesktopPowerShellScript('click_element'), /mouse_event/);
  assert.match(buildDesktopPowerShellScript('type_text'), /Clipboard\]::SetText/);
  assert.match(buildDesktopPowerShellScript('capture_screenshot'), /CopyFromScreen/);
});
