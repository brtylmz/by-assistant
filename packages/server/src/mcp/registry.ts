import fs from 'node:fs';
import path from 'node:path';
import type { ToolRisk } from '@by-assistant/shared';
import { WORKSPACE_ROOT } from '../env.js';

export interface McpServerDefinition {
  id: string;
  label: string;
  description: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  requiredEnvVars: string[];
  /**
   * Optional alternative groups where at least one group must be satisfied
   * (e.g. single URL env var OR multi-instance list env var).
   */
  requiredEnvAlternatives?: string[][];
  /**
   * Optional alternative groups where at least one group must be satisfied
   * (e.g. PAT token OR Basic auth username+password).
   */
  authEnvAlternatives?: string[][];
  readTools: string[];
  writeTools: string[];
  defaultRisk: ToolRisk;
}

function resolveBuiltinMcpLaunch(subDir: string): { command: string; args: string[] } {
  const distEntry = path.join(
    WORKSPACE_ROOT,
    'packages',
    'mcp-servers',
    'dist',
    subDir,
    'index.js',
  );
  if (fs.existsSync(distEntry)) {
    return { command: process.execPath, args: [distEntry] };
  }
  const srcEntry = path.join(
    WORKSPACE_ROOT,
    'packages',
    'mcp-servers',
    'src',
    subDir,
    'index.ts',
  );
  const tsxBin = path.join(WORKSPACE_ROOT, 'node_modules', '.bin', 'tsx');
  if (fs.existsSync(tsxBin)) {
    return { command: tsxBin, args: [srcEntry] };
  }
  return { command: 'npx', args: ['tsx', srcEntry] };
}

export function getMissingEnvVars(def: McpServerDefinition): string[] {
  const missing: string[] = [];
  for (const v of def.requiredEnvVars) {
    if (!(process.env[v] ?? '').trim()) {
      missing.push(v);
    }
  }
  if (def.requiredEnvAlternatives && def.requiredEnvAlternatives.length > 0) {
    const anySatisfied = def.requiredEnvAlternatives.some((group) =>
      group.every((v) => Boolean((process.env[v] ?? '').trim())),
    );
    if (!anySatisfied) {
      missing.push(
        def.requiredEnvAlternatives.map((g) => g.join(' + ')).join(' VEYA '),
      );
    }
  }
  if (def.authEnvAlternatives && def.authEnvAlternatives.length > 0) {
    const anySatisfied = def.authEnvAlternatives.some((group) =>
      group.every((v) => Boolean((process.env[v] ?? '').trim())),
    );
    if (!anySatisfied) {
      missing.push(
        def.authEnvAlternatives.map((g) => g.join(' + ')).join(' VEYA '),
      );
    }
  }
  return missing;
}

export function loadMcpRegistry(): McpServerDefinition[] {
  const builtin: McpServerDefinition[] = [
    {
      id: 'filesystem',
      label: 'Lokal Dosya Sistemi',
      description: 'Lokal dizin ve dosyalarda okuma, arama, yazma ve düzenleme.',
      ...resolveBuiltinMcpLaunch('filesystem'),
      requiredEnvVars: [],
      readTools: ['list_directory', 'read_file', 'search_files', 'grep_content'],
      writeTools: ['write_file', 'edit_file'],
      defaultRisk: 'write',
    },
    {
      id: 'jira',
      label: 'On-Prem Jira',
      description:
        'Jira Server/DC kartları, workflow geçişleri, board/sprint yönetimi, güncelleme ve yorum.',
      ...resolveBuiltinMcpLaunch('jira'),
      requiredEnvVars: ['JIRA_BASE_URL'],
      authEnvAlternatives: [['JIRA_API_TOKEN'], ['JIRA_USERNAME', 'JIRA_PASSWORD']],
      readTools: [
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
      ],
      writeTools: [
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
      defaultRisk: 'write',
    },
    {
      id: 'confluence',
      label: 'On-Prem Confluence',
      description:
        'Confluence dokümanlarında arama, sayfa okuma, yeni sayfa oluşturma ve sayfa güncelleme.',
      ...resolveBuiltinMcpLaunch('confluence'),
      requiredEnvVars: ['CONFLUENCE_BASE_URL'],
      authEnvAlternatives: [
        ['CONFLUENCE_API_TOKEN'],
        ['CONFLUENCE_USERNAME', 'CONFLUENCE_PASSWORD'],
      ],
      readTools: ['search_pages', 'get_page', 'list_spaces', 'get_page_children'],
      writeTools: ['create_page', 'update_page'],
      defaultRisk: 'write',
    },
    {
      id: 'gitlab',
      label: 'On-Prem GitLab & Git',
      description:
        'GitLab proje arama, dosya okuma, lokal dizine clone alma ve git komutları.',
      ...resolveBuiltinMcpLaunch('gitlab'),
      requiredEnvVars: ['GITLAB_BASE_URL', 'GITLAB_TOKEN'],
      readTools: [
        'search_projects',
        'get_project',
        'list_branches',
        'get_repo_file',
        'git_inspect',
      ],
      writeTools: ['clone_project', 'git_exec'],
      defaultRisk: 'write',
    },
    {
      id: 'concourse',
      label: 'On-Prem Concourse CI/CD (v8.3.4)',
      description:
        'Concourse pipeline larını, deployment geçmişini (ne zaman taşındı), build input/output resource versiyonlarını, logları inceleme ve job tetikleme.',
      ...resolveBuiltinMcpLaunch('concourse'),
      requiredEnvVars: [],
      requiredEnvAlternatives: [['CONCOURSE_BASE_URL'], ['CONCOURSE_INSTANCES']],
      readTools: [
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
      ],
      writeTools: [
        'trigger_job',
        'abort_build',
        'set_pipeline_paused',
        'set_job_paused',
      ],
      defaultRisk: 'write',
    },
    {
      id: 'opensearch',
      label: 'On-Prem OpenSearch',
      description: 'API Gateway log indexleri, mapping inceleme, log arama ve aggregation.',
      ...resolveBuiltinMcpLaunch('opensearch'),
      requiredEnvVars: [],
      requiredEnvAlternatives: [['OPENSEARCH_BASE_URL'], ['OPENSEARCH_CLUSTERS']],
      readTools: ['list_clusters', 'list_indices', 'get_index_mapping', 'search_logs', 'aggregate_logs'],
      writeTools: [],
      defaultRisk: 'read',
    },
    {
      id: 'influxdb',
      label: 'On-Prem InfluxDB v1',
      description: 'Salt okunur InfluxQL ile API Gateway metriklerini ve şemayı sorgulama.',
      ...resolveBuiltinMcpLaunch('influxdb'),
      requiredEnvVars: [],
      requiredEnvAlternatives: [['INFLUXDB_BASE_URL'], ['INFLUXDB_INSTANCES']],
      readTools: ['list_instances', 'list_databases', 'show_measurements', 'show_schema', 'query_metrics'],
      writeTools: [],
      defaultRisk: 'read',
    },
    {
      id: 'terminal',
      label: 'Lokal Terminal',
      description:
        'Lokal makinede shell/terminal komutları çalıştırma (onay mekanizmalı) ve ortam bilgisi.',
      ...resolveBuiltinMcpLaunch('terminal'),
      requiredEnvVars: [],
      readTools: ['get_environment_info'],
      writeTools: ['run_command'],
      defaultRisk: 'write',
    },
    {
      id: 'outlook',
      label: 'On-Prem Outlook (Salt Okunur)',
      description:
        'Windows Classic Outlook üzerinden salt okunur mail listeleme, tarih/To/konu filtreleme ve okuma.',
      ...resolveBuiltinMcpLaunch('outlook'),
      requiredEnvVars: [],
      readTools: ['get_mailbox_info', 'list_folders', 'search_emails', 'get_email'],
      writeTools: [],
      defaultRisk: 'read',
    },
    {
      id: 'browser',
      label: 'Chrome Tarayıcı Otomasyonu',
      description:
        'Mevcut Chrome/Edge üzerinden sayfa inceleme, tıklama, form doldurma ve ekran görüntüsü alma.',
      ...resolveBuiltinMcpLaunch('browser'),
      requiredEnvVars: [],
      readTools: [
        'list_tabs',
        'select_tab',
        'open_page',
        'get_page_snapshot',
        'get_page_text',
        'take_screenshot',
        'get_console_errors',
        'wait_for',
        'scroll',
      ],
      writeTools: ['click', 'fill', 'select_option', 'press_key', 'batch_actions', 'close_browser'],
      defaultRisk: 'write',
    },
    {
      id: 'desktop',
      label: 'Windows Masaüstü & Pencere Otomasyonu',
      description:
        'Windows pencereleri açma/geçiş, önbellekli UI Automation okuma, tıklama, kısayol, kaydırma ve toplu aksiyonlar (Skype, Postman vb.).',
      ...resolveBuiltinMcpLaunch('desktop'),
      requiredEnvVars: [],
      readTools: ['list_windows', 'wait_for_window', 'inspect_window', 'capture_screenshot'],
      writeTools: [
        'launch_app',
        'focus_window',
        'click_element',
        'type_text',
        'send_keys',
        'scroll',
        'batch_actions',
      ],
      defaultRisk: 'write',
    },
  ];

  const customConfigPath = path.join(WORKSPACE_ROOT, 'mcp-servers.json');
  if (fs.existsSync(customConfigPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(customConfigPath, 'utf8')) as {
        servers?: Array<{
          id: string;
          label?: string;
          description?: string;
          command: string;
          args?: string[];
          env?: Record<string, string>;
          readTools?: string[];
          writeTools?: string[];
        }>;
      };
      for (const s of raw.servers ?? []) {
        if (!s.id || !s.command) continue;
        builtin.push({
          id: s.id,
          label: s.label ?? s.id,
          description: s.description ?? 'Harici özel MCP server',
          command: s.command,
          args: s.args ?? [],
          env: s.env,
          requiredEnvVars: [],
          readTools: s.readTools ?? [],
          writeTools: s.writeTools ?? [],
          defaultRisk: 'write',
        });
      }
    } catch (err) {
      console.error('[MCP] mcp-servers.json okunamadı:', err);
    }
  }

  return builtin;
}
