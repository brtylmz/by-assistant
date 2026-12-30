import type {
  AgentMode,
  ApprovalMode,
  ChatMessage,
  LlmProvider,
  McpServerInfo,
  McpServerStatus,
  ToolCallStatus,
  ToolCallTrace,
} from '@by-assistant/shared';

export const MAP_CANVAS_WIDTH = 1240;
export const MAP_CANVAS_HEIGHT = 760;
export const HUB_CENTER = { x: 620, y: 405 };
export const HUB_RADIUS = 96;

export type MapNodeStatus =
  | 'running'
  | 'pending_approval'
  | 'completed'
  | 'error'
  | 'rejected'
  | 'idle'
  | 'disabled';

export type MapScope = 'turn' | 'conversation';

export type LlmPhase =
  | 'idle'
  | 'thinking'
  | 'calling_tools'
  | 'waiting_approval'
  | 'streaming'
  | 'completed'
  | 'error';

export interface MapPoint {
  x: number;
  y: number;
}

export interface MapToolNode {
  id: string;
  label: string;
  subtitle: string;
  wing: 'left' | 'right' | 'top' | 'bottom';
  x: number;
  y: number;
  width: number;
  height: number;
  portX: number;
  portY: number;
  hubPortX: number;
  hubPortY: number;
  curvePath: string;
  labelPoint: MapPoint;
  status: MapNodeStatus;
  available: boolean;
  enabled: boolean;
  serverStatus?: McpServerStatus;
  toolCount: number;
  calls: ToolCallTrace[];
  activeCall: ToolCallTrace | null;
  lastCall: ToolCallTrace | null;
  summary: string;
  totalDurationMs: number;
  isMostRecent: boolean;
}

export interface MapSubagentEdge {
  id: string;
  targetNodeId: string;
  curvePath: string;
  status: MapNodeStatus;
  callCount: number;
}

export interface MapGraphSnapshot {
  nodes: MapToolNode[];
  subagentEdges?: MapSubagentEdge[];
  orchestratorMode?: boolean;
  orderedCalls: ToolCallTrace[];
  activeRunningCount: number;
  completedCount: number;
  errorCount: number;
  hasPendingApproval: boolean;
  llmPhase: LlmPhase;
  mostRecentCallId: string | null;
  canvasWidth: number;
  canvasHeight: number;
  hubCenter: MapPoint;
}

const LEFT_WING_IDS = ['filesystem', 'terminal', 'browser', 'desktop'];
const RIGHT_WING_IDS = [
  'jira',
  'confluence',
  'gitlab',
  'concourse',
  'opensearch',
  'influxdb',
  'outlook',
];

const DEFAULT_LABELS: Record<string, { label: string; subtitle: string }> = {
  filesystem: { label: 'Dosya Sistemi', subtitle: 'Lokal okuma & düzenleme' },
  terminal: { label: 'Lokal Terminal', subtitle: 'Shell komut yürütme' },
  browser: { label: 'Tarayıcı', subtitle: 'Chrome / Edge otomasyonu' },
  desktop: { label: 'Masaüstü', subtitle: 'Windows UI otomasyonu' },
  copilot: { label: 'Copilot CLI', subtitle: 'Harici ajan araçları' },
  jira: { label: 'Jira', subtitle: 'Ticket & board yönetimi' },
  confluence: { label: 'Confluence', subtitle: 'Doküman & wiki arama' },
  gitlab: { label: 'GitLab & Git', subtitle: 'Repo, branch & clone' },
  concourse: { label: 'Concourse CI/CD', subtitle: 'Pipeline & build logları' },
  opensearch: { label: 'OpenSearch', subtitle: 'Gateway log & analiz' },
  influxdb: { label: 'InfluxDB v1', subtitle: 'Metrik & şema sorgulama' },
  outlook: { label: 'Outlook', subtitle: 'Salt okunur e-posta' },
  memory: { label: 'Hafıza & Notlar', subtitle: 'Kalıcı bilgi tabanı' },
  model: { label: 'Aktif Model', subtitle: 'LLM çıkarım motoru' },
  guard: { label: 'Onay & Etkileşim', subtitle: 'İzin kontrolü & soru' },
  subagent: { label: 'Alt Ajanlar', subtitle: 'Paralel alt model' },
};

const MEMORY_TOOLS = new Set(['search_notes', 'save_note', 'delete_note']);

function truncate(text: string, maxLen = 44): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function pickArgString(args: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const val = args[k];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return null;
}

function basenameLike(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || p;
}

/**
 * Produces a concise Turkish 1-line operation summary for a tool call.
 */
export function summarizeToolCall(tc: ToolCallTrace): string {
  const args = tc.args ?? {};
  const tool = tc.toolName;
  const server = tc.serverId;

  if (server === 'jira') {
    const key = pickArgString(args, ['issueKey', 'issue_key', 'key', 'issueId']);
    if (tool === 'get_team_tickets') return truncate('Takım ticketları okunuyor');
    if (tool === 'get_my_issues') return truncate('Bana atanan kartlar listeleniyor');
    if (tool === 'list_boards') return truncate('Jira boardları listeleniyor');
    if (tool === 'search_issues') {
      const jql = pickArgString(args, ['jql', 'query']);
      return truncate(jql ? `JQL: ${jql}` : 'Ticket aranıyor');
    }
    if (tool === 'transition_issue') {
      const status = pickArgString(args, ['status', 'transition', 'transitionName']);
      return truncate(key ? `${key} → ${status ?? 'statü geçişi'}` : 'Statü güncelleniyor');
    }
    if (tool === 'get_issue' && key) return truncate(`Kart okunuyor: ${key}`);
    if (tool === 'add_comment' && key) return truncate(`Yorum ekleniyor: ${key}`);
    if (tool === 'update_issue' && key) return truncate(`Güncelleniyor: ${key}`);
    if (tool === 'create_issue') {
      const summary = pickArgString(args, ['summary', 'title']);
      return truncate(summary ? `Kart açılıyor: ${summary}` : 'Yeni kart açılıyor');
    }
    if (key) return truncate(`${tool}: ${key}`);
  }

  if (server === 'opensearch') {
    const idx = pickArgString(args, ['index', 'index_name', 'indexPattern']);
    const q = pickArgString(args, ['query', 'q', 'search', 'lucene']);
    const cluster = pickArgString(args, ['cluster']);
    if (tool === 'list_clusters') return truncate('Cluster ortamları listeleniyor');
    if (tool === 'list_indices') {
      return truncate(cluster ? `${cluster} indexleri` : 'Indexler listeleniyor');
    }
    if (tool === 'get_index_mapping') {
      return truncate(idx ? `Mapping: ${idx}` : 'Index şeması okunuyor');
    }
    if (tool === 'search_logs' || tool === 'aggregate_logs') {
      const target = idx || q || cluster;
      return truncate(
        tool === 'aggregate_logs'
          ? target
            ? `Agg: ${target}`
            : 'Log agregasyonu çalışıyor'
          : target
            ? `Log: ${target}`
            : 'Log aranıyor',
      );
    }
  }

  if (server === 'influxdb') {
    const meas = pickArgString(args, ['measurement']);
    const query = pickArgString(args, ['query', 'influxql']);
    const inst = pickArgString(args, ['instance']);
    if (tool === 'list_instances') return truncate('InfluxDB ortamları listeleniyor');
    if (tool === 'show_measurements') {
      return truncate(inst ? `${inst} measurementları` : 'Measurement listesi');
    }
    if (tool === 'show_schema') {
      return truncate(meas ? `Şema: ${meas}` : 'InfluxDB şeması okunuyor');
    }
    if (tool === 'query_metrics') {
      return truncate(query || meas || 'Metrik sorgulanıyor');
    }
  }

  if (server === 'filesystem') {
    const p = pickArgString(args, ['path', 'file_path', 'filePath', 'dir', 'directory']);
    const q = pickArgString(args, ['pattern', 'query', 'q']);
    if (tool === 'read_file' && p) return truncate(`Oku: ${basenameLike(p)}`);
    if (tool === 'write_file' && p) return truncate(`Yaz: ${basenameLike(p)}`);
    if (tool === 'edit_file' && p) return truncate(`Düzenle: ${basenameLike(p)}`);
    if (tool === 'list_directory' && p) return truncate(`Liste: ${basenameLike(p)}`);
    if (tool === 'grep_content' && q) return truncate(`Ara: ${q}`);
    if (tool === 'search_files' && (q || p)) return truncate(`Dosya ara: ${q ?? basenameLike(p!)}`);
  }

  if (server === 'gitlab') {
    const project = pickArgString(args, ['project', 'project_id', 'repo', 'repository', 'query']);
    const file = pickArgString(args, ['file_path', 'path']);
    if (tool === 'get_repo_file' && file) return truncate(`Dosya: ${basenameLike(file)}`);
    if (tool === 'clone_project' && project) return truncate(`Clone: ${project}`);
    if (tool === 'git_exec' || tool === 'git_inspect') {
      const cmd = pickArgString(args, ['command', 'args']);
      return truncate(cmd ? `git ${cmd}` : `Git: ${tool}`);
    }
    if (project) return truncate(`Proje: ${project}`);
  }

  if (server === 'concourse') {
    const pipeline = pickArgString(args, ['pipeline', 'pipeline_name']);
    const job = pickArgString(args, ['job', 'job_name']);
    if (tool === 'trigger_job' && job) return truncate(`Tetikle: ${job}`);
    if (tool === 'get_build_logs') return truncate(job ? `Build log: ${job}` : 'Build logu okunuyor');
    if (pipeline && job) return truncate(`${pipeline}/${job}`);
    if (pipeline) return truncate(`Pipeline: ${pipeline}`);
  }

  if (server === 'confluence') {
    const title = pickArgString(args, ['title', 'query', 'q', 'cql', 'pageId', 'page_id']);
    if (tool === 'search_pages') return truncate(title ? `Ara: ${title}` : 'Sayfa aranıyor');
    if (tool === 'get_page') return truncate(title ? `Sayfa: ${title}` : 'Sayfa okunuyor');
    if (tool === 'create_page') return truncate(title ? `Oluştur: ${title}` : 'Sayfa oluşturuluyor');
    if (tool === 'update_page') return truncate(title ? `Güncelle: ${title}` : 'Sayfa güncelleniyor');
  }

  if (server === 'terminal') {
    const cmd = pickArgString(args, ['command', 'cmd']);
    if (tool === 'get_environment_info') return truncate('Ortam bilgisi alınıyor');
    if (cmd) return truncate(`$ ${cmd}`);
  }

  if (server === 'outlook') {
    const q = pickArgString(args, ['query', 'subject', 'sender', 'from', 'received_after']);
    if (tool === 'search_emails') return truncate(q ? `Mail: ${q}` : 'Mailler taranıyor');
    if (tool === 'get_email') return truncate('Mail içeriği okunuyor');
  }

  if (server === 'browser') {
    const url = pickArgString(args, ['url', 'url_contains']);
    const ref = pickArgString(args, ['ref', 'selector', 'text']);
    const filter = pickArgString(args, ['filter_text']);
    if (tool === 'open_page' && url) return truncate(url);
    if (tool === 'get_page_snapshot') {
      return truncate(filter ? `Tarama: ${filter}` : 'Sayfa elemanları taranıyor');
    }
    if (tool === 'wait_for') {
      const target = pickArgString(args, ['selector', 'text', 'url_contains']);
      return truncate(target ? `Bekle: ${target}` : 'Sayfa koşulu bekleniyor');
    }
    if (tool === 'scroll') {
      const dir = pickArgString(args, ['direction']);
      const labels: Record<string, string> = {
        down: 'Aşağı kaydır',
        up: 'Yukarı kaydır',
        top: 'Başa dön',
        bottom: 'Sona in',
      };
      return truncate(labels[dir ?? ''] ?? 'Sayfa kaydırılıyor');
    }
    if (tool === 'batch_actions') {
      const count = Array.isArray(args.actions) ? args.actions.length : 0;
      return truncate(count > 0 ? `Toplu işlem (${count} adım)` : 'Toplu tarayıcı işlemi');
    }
    if (tool === 'click' && ref) return truncate(`Tıkla: ${ref}`);
    if (tool === 'fill' && ref) return truncate(`Doldur: ${ref}`);
    if (url) return truncate(url);
  }

  if (server === 'desktop') {
    const win = pickArgString(args, ['windowTitle', 'title', 'title_contains', 'process_name', 'hwnd', 'name_contains', 'name', 'text']);
    if (tool === 'list_windows') return truncate('Pencereler listeleniyor');
    if (tool === 'launch_app') {
      const target = pickArgString(args, ['target']);
      return truncate(target ? `Aç: ${target}` : 'Uygulama başlatılıyor');
    }
    if (tool === 'wait_for_window') {
      const target = pickArgString(args, ['title_contains', 'process_name']);
      return truncate(target ? `Bekle: ${target}` : 'Pencere bekleniyor');
    }
    if (tool === 'inspect_window') {
      const filter = pickArgString(args, ['filter_text']);
      const target = pickArgString(args, ['title_contains', 'process_name', 'hwnd']);
      if (filter) return truncate(`İncele: ${filter}`);
      return truncate(target ? `İncele: ${target}` : 'Pencere inceleniyor');
    }
    if (tool === 'focus_window') return truncate(win ? `Odakla: ${win}` : 'Pencere öne getiriliyor');
    if (tool === 'click_element') {
      const el = pickArgString(args, ['name_contains', 'automation_id', 'control_type']);
      return truncate(el ? `Tıkla: ${el}` : 'Masaüstü tıklaması');
    }
    if (tool === 'type_text') {
      const txt = pickArgString(args, ['text']);
      return truncate(txt ? `Yaz: ${txt}` : 'Metin yazılıyor');
    }
    if (tool === 'send_keys') {
      const keys = pickArgString(args, ['keys']);
      return truncate(keys ? `Tuş: ${keys}` : 'Kısayol gönderiliyor');
    }
    if (tool === 'scroll') {
      const dir = pickArgString(args, ['direction']);
      return truncate(dir === 'up' ? 'Yukarı kaydır' : 'Aşağı kaydır');
    }
    if (tool === 'batch_actions') {
      const count = Array.isArray(args.actions) ? args.actions.length : 0;
      return truncate(count > 0 ? `Toplu işlem (${count} adım)` : 'Toplu masaüstü işlemi');
    }
    if (win) return truncate(win);
  }

  if (server === 'subagent' || (server === 'assistant' && tool === 'delegate_task')) {
    const role = tc.subagentRole || pickArgString(args, ['role']) || 'Alt Ajan';
    const task = pickArgString(args, ['task']);
    return truncate(task ? `${role}: ${task}` : role);
  }

  if (server === 'assistant') {
    const title = pickArgString(args, ['title', 'question', 'query']);
    if (tool === 'save_note') return truncate(title ? `Not kaydet: ${title}` : 'Kalıcı not kaydediliyor');
    if (tool === 'search_notes') return truncate(title ? `Not ara: ${title}` : 'Notlar taranıyor');
    if (tool === 'delete_note') return truncate('Not siliniyor');
    if (tool === 'ask_user') return truncate(title ? `Soru: ${title}` : 'Kullanıcı yanıtı bekleniyor');
  }

  if (server === 'copilot') {
    if (tool === 'approve_copilot_permissions') return truncate('Copilot izin onayı bekleniyor');
  }

  const genericValue = pickArgString(args, [
    'query',
    'q',
    'path',
    'file_path',
    'command',
    'url',
    'title',
    'key',
    'issueKey',
    'pipeline',
    'job',
    'index',
    'measurement',
    'project',
    'name',
  ]);
  if (genericValue) {
    return truncate(`${tool}: ${genericValue}`);
  }
  return truncate(tool.replace(/_/g, ' '));
}

/**
 * Evaluates a point along a cubic Bézier curve for parameter `t` in [0, 1].
 */
export function cubicBezierPoint(
  p0: MapPoint,
  p1: MapPoint,
  p2: MapPoint,
  p3: MapPoint,
  t: number,
): MapPoint {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

/**
 * Extracts tool call traces for either the active/latest turn or the entire conversation.
 */
export function extractToolCallsForScope(
  messages: ChatMessage[],
  streamingMessage: ChatMessage | null,
  scope: MapScope,
): ToolCallTrace[] {
  if (scope === 'conversation') {
    const all: ToolCallTrace[] = [];
    for (const msg of messages) {
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        all.push(...msg.toolCalls);
      }
    }
    if (streamingMessage?.toolCalls && streamingMessage.toolCalls.length > 0) {
      all.push(...streamingMessage.toolCalls);
    }
    return all;
  }

  // scope === 'turn'
  if (streamingMessage) {
    return streamingMessage.toolCalls ? [...streamingMessage.toolCalls] : [];
  }

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return [...msg.toolCalls];
    }
  }
  return [];
}

/**
 * Applies a replay step index to a list of tool calls so previous steps appear completed
 * and the current replay step appears actively running.
 */
export function applyReplayStep(
  calls: ToolCallTrace[],
  replayIndex: number | null,
): ToolCallTrace[] {
  if (replayIndex === null || calls.length === 0) {
    return calls;
  }
  const clamped = Math.min(Math.max(0, replayIndex), calls.length - 1);
  return calls.slice(0, clamped + 1).map((call, idx) => {
    if (idx < clamped) {
      const nextStatus: ToolCallStatus = call.status === 'running' ? 'completed' : call.status;
      return { ...call, status: nextStatus };
    }
    return { ...call, status: 'running' };
  });
}

/**
 * Realistic API Gateway workflow trace used exclusively when previewing the map on an empty chat.
 */
export function createDemoToolCalls(): ToolCallTrace[] {
  const base = Date.now() - 4500;
  return [
    {
      id: 'demo-jira-1',
      serverId: 'jira',
      serverLabel: 'Jira',
      toolName: 'get_team_tickets',
      risk: 'read',
      args: { filter: 'APIGW açık kritik kartlar', maxResults: 10 },
      status: 'completed',
      result: JSON.stringify({ total: 4, topIssue: 'APIGW-412 — 504 Upstream Timeout' }, null, 2),
      startedAt: new Date(base).toISOString(),
      durationMs: 420,
    },
    {
      id: 'demo-os-2',
      serverId: 'opensearch',
      serverLabel: 'OpenSearch',
      toolName: 'search_logs',
      risk: 'read',
      args: { cluster: 'prod-apigw', index: 'apigw-logs-*', query: 'status:504 AND route:/payments' },
      status: 'completed',
      result: JSON.stringify({ hits: 128, peakMinute: '08:42', upstream: 'payment-api:8443' }, null, 2),
      startedAt: new Date(base + 600).toISOString(),
      durationMs: 680,
    },
    {
      id: 'demo-gitlab-3',
      serverId: 'gitlab',
      serverLabel: 'GitLab & Git',
      toolName: 'get_repo_file',
      risk: 'read',
      args: { project: 'apigw/payment-route', file_path: 'config/upstream-timeouts.yml' },
      status: 'completed',
      result: 'read_timeout_ms: 3000\nretries: 2\ncircuit_breaker: enabled',
      startedAt: new Date(base + 1400).toISOString(),
      durationMs: 310,
    },
    {
      id: 'demo-influx-4',
      serverId: 'influxdb',
      serverLabel: 'InfluxDB v1',
      toolName: 'query_metrics',
      risk: 'read',
      args: {
        instance: 'prod',
        query: 'SELECT percentile(latency_ms, 95) FROM apigw_requests WHERE time > now() - 1h',
      },
      status: 'completed',
      result: JSON.stringify({ p95_ms: 3240, baseline_ms: 480 }, null, 2),
      startedAt: new Date(base + 1900).toISOString(),
      durationMs: 540,
    },
    {
      id: 'demo-memory-5',
      serverId: 'assistant',
      serverLabel: 'Asistan Hafıza',
      toolName: 'save_note',
      risk: 'write',
      args: {
        title: 'payment-route timeout bulgusu',
        category: 'apigw',
        content: '- **Upstream**: payment-api:8443\n- **p95 Latency**: 3240ms',
      },
      status: 'completed',
      result: JSON.stringify({ ok: true, action: 'updated' }),
      startedAt: new Date(base + 2600).toISOString(),
      durationMs: 110,
    },
  ];
}

function mapToolCallToNodeId(tc: ToolCallTrace): string {
  if (tc.serverId === 'subagent') {
    return 'subagent';
  }
  if (tc.serverId === 'assistant') {
    if (tc.toolName === 'delegate_task') return 'subagent';
    if (MEMORY_TOOLS.has(tc.toolName)) return 'memory';
    return 'guard';
  }
  return tc.serverId;
}

function computeNodeStatus(
  calls: ToolCallTrace[],
  isAvailable: boolean,
  isEnabled: boolean,
): MapNodeStatus {
  if (calls.some((c) => c.status === 'running')) return 'running';
  if (calls.some((c) => c.status === 'pending_approval')) return 'pending_approval';
  if (calls.length > 0) {
    const latest = calls[calls.length - 1];
    if (latest.status === 'error') return 'error';
    if (calls.some((c) => c.status === 'completed')) return 'completed';
    if (latest.status === 'rejected') return 'rejected';
  }
  if (!isEnabled || !isAvailable) return 'disabled';
  return 'idle';
}

function resolveWingCurve(
  hubCenter: MapPoint,
  wing: 'left' | 'right' | 'top' | 'bottom',
  portX: number,
  portY: number,
  index: number,
  count: number,
): { hubPortX: number; hubPortY: number; curvePath: string; labelPoint: MapPoint } {
  const safeCount = Math.max(1, count);
  const spreadRatio = safeCount === 1 ? 0 : (index / (safeCount - 1)) * 2 - 1; // [-1, 1]

  if (wing === 'bottom') {
    const hubPortX = Math.round(hubCenter.x);
    const hubPortY = Math.round(hubCenter.y + HUB_RADIUS);
    const p0: MapPoint = { x: hubPortX, y: hubPortY };
    const p3: MapPoint = { x: portX, y: portY };
    const midY = (p0.y + p3.y) / 2;
    const p1: MapPoint = { x: p0.x, y: midY };
    const p2: MapPoint = { x: p3.x, y: midY };
    return {
      hubPortX,
      hubPortY,
      curvePath: `M ${p0.x} ${p0.y} C ${Math.round(p1.x)} ${Math.round(p1.y)}, ${Math.round(p2.x)} ${Math.round(p2.y)}, ${p3.x} ${p3.y}`,
      labelPoint: cubicBezierPoint(p0, p1, p2, p3, 0.5),
    };
  }

  if (wing === 'top') {
    const angle = -Math.PI / 2 + spreadRatio * 0.56;
    const hubPortX = Math.round(hubCenter.x + Math.cos(angle) * HUB_RADIUS);
    const hubPortY = Math.round(hubCenter.y + Math.sin(angle) * HUB_RADIUS);
    const p0: MapPoint = { x: portX, y: portY };
    const p3: MapPoint = { x: hubPortX, y: hubPortY };
    const midY = (p0.y + p3.y) / 2;
    const p1: MapPoint = { x: p0.x, y: midY };
    const p2: MapPoint = { x: p3.x, y: midY };
    return {
      hubPortX,
      hubPortY,
      curvePath: `M ${p0.x} ${p0.y} C ${Math.round(p1.x)} ${Math.round(p1.y)}, ${Math.round(p2.x)} ${Math.round(p2.y)}, ${p3.x} ${p3.y}`,
      labelPoint: cubicBezierPoint(p0, p1, p2, p3, 0.45),
    };
  }

  const maxAngle = 0.88;
  const angle = wing === 'left' ? Math.PI - spreadRatio * maxAngle : spreadRatio * maxAngle;
  const hubPortX = Math.round(hubCenter.x + Math.cos(angle) * HUB_RADIUS);
  const hubPortY = Math.round(hubCenter.y + Math.sin(angle) * HUB_RADIUS);
  const p0: MapPoint = { x: hubPortX, y: hubPortY };
  const p3: MapPoint = { x: portX, y: portY };
  const dx = Math.abs(p3.x - p0.x);
  const cpOffset = Math.max(76, Math.round(dx * 0.48));
  const p1: MapPoint = {
    x: wing === 'left' ? p0.x - cpOffset : p0.x + cpOffset,
    y: p0.y,
  };
  const p2: MapPoint = {
    x: wing === 'left' ? p3.x + cpOffset : p3.x - cpOffset,
    y: p3.y,
  };

  return {
    hubPortX,
    hubPortY,
    curvePath: `M ${p0.x} ${p0.y} C ${Math.round(p1.x)} ${Math.round(p1.y)}, ${Math.round(p2.x)} ${Math.round(p2.y)}, ${p3.x} ${p3.y}`,
    labelPoint: cubicBezierPoint(p0, p1, p2, p3, 0.56),
  };
}

/**
 * Builds the complete SVG + HTML node graph snapshot for the interactive Agent Workflow Map.
 */
export function buildWorkflowMapSnapshot(params: {
  servers: McpServerInfo[];
  calls: ToolCallTrace[];
  activeProvider: LlmProvider;
  activeModel: string;
  agentMode?: AgentMode;
  subagentModel?: string;
  approvalMode: ApprovalMode;
  isBusy: boolean;
  isStreamingText: boolean;
  hasPendingApproval: boolean;
  activeNotesCount: number;
  hasError?: boolean;
}): MapGraphSnapshot {
  const {
    servers,
    calls,
    activeProvider,
    activeModel,
    agentMode = 'single',
    subagentModel = '',
    approvalMode,
    isBusy,
    isStreamingText,
    hasPendingApproval,
    activeNotesCount,
    hasError = false,
  } = params;

  const isOrchestratorMode =
    (agentMode === 'orchestrator' && activeProvider === 'litellm') ||
    calls.some((c) => mapToolCallToNodeId(c) === 'subagent');
  const effectiveSubModel = subagentModel.trim() || activeModel || 'Alt Model';

  const serverById = new Map<string, McpServerInfo>();
  for (const s of servers) {
    serverById.set(s.id, s);
  }

  const callsByNode = new Map<string, ToolCallTrace[]>();
  for (const call of calls) {
    const nodeId = mapToolCallToNodeId(call);
    const list = callsByNode.get(nodeId) ?? [];
    list.push(call);
    callsByNode.set(nodeId, list);
  }

  const mostRecentCall = calls.length > 0 ? calls[calls.length - 1] : null;
  const mostRecentNodeId = mostRecentCall ? mapToolCallToNodeId(mostRecentCall) : null;

  // Determine left & right wing node IDs (preserve stable curated ordering, append extras)
  const leftIds: string[] = [];
  const rightIds: string[] = [];
  const placed = new Set<string>(['memory', 'model', 'guard', 'assistant', 'subagent']);

  for (const id of LEFT_WING_IDS) {
    if (serverById.has(id) || callsByNode.has(id)) {
      leftIds.push(id);
      placed.add(id);
    }
  }
  if (activeProvider === 'copilot' || callsByNode.has('copilot')) {
    leftIds.push('copilot');
    placed.add('copilot');
  }

  for (const id of RIGHT_WING_IDS) {
    if (serverById.has(id) || callsByNode.has(id)) {
      rightIds.push(id);
      placed.add(id);
    }
  }

  // Append custom MCP servers or any unknown called serverIds to the right wing
  for (const s of servers) {
    if (!placed.has(s.id)) {
      rightIds.push(s.id);
      placed.add(s.id);
    }
  }
  for (const nodeId of callsByNode.keys()) {
    if (!placed.has(nodeId)) {
      rightIds.push(nodeId);
      placed.add(nodeId);
    }
  }

  const rightHeight = 62;
  const rightGap = 16;
  const leftHeight = 68;
  const leftGap = 24;
  const cardWidth = 236;

  const rightStackHeight =
    rightIds.length > 0 ? rightIds.length * rightHeight + (rightIds.length - 1) * rightGap : 0;
  const leftStackHeight =
    leftIds.length > 0 ? leftIds.length * leftHeight + (leftIds.length - 1) * leftGap : 0;
  const baseCanvasHeight = Math.max(
    MAP_CANVAS_HEIGHT,
    Math.max(rightStackHeight, leftStackHeight) + 230,
  );
  const hubCenter: MapPoint = {
    x: HUB_CENTER.x,
    y: baseCanvasHeight > MAP_CANVAS_HEIGHT ? Math.round(baseCanvasHeight / 2 + 45) : HUB_CENTER.y,
  };
  const canvasHeight = isOrchestratorMode
    ? Math.max(baseCanvasHeight, hubCenter.y + 275)
    : baseCanvasHeight;

  const activeRunningCount = calls.filter((c) => c.status === 'running').length;
  const completedCount = calls.filter((c) => c.status === 'completed').length;
  const errorCount = calls.filter((c) => c.status === 'error').length;

  let llmPhase: LlmPhase = 'idle';
  if (hasPendingApproval || calls.some((c) => c.status === 'pending_approval')) {
    llmPhase = 'waiting_approval';
  } else if (activeRunningCount > 0) {
    llmPhase = 'calling_tools';
  } else if (isBusy && isStreamingText) {
    llmPhase = 'streaming';
  } else if (isBusy) {
    llmPhase = 'thinking';
  } else if (hasError) {
    llmPhase = 'error';
  } else if (calls.length > 0) {
    llmPhase = 'completed';
  }

  const nodes: MapToolNode[] = [];

  // Top capability nodes: Memory, Active Model, Guard/Approval
  const topSpecs: Array<{
    id: 'memory' | 'model' | 'guard';
    x: number;
    y: number;
    label: string;
    subtitle: string;
    status: MapNodeStatus;
    summary: string;
    toolCount: number;
  }> = [
    {
      id: 'memory',
      x: 362,
      y: 96,
      label: DEFAULT_LABELS.memory.label,
      subtitle: `${activeNotesCount} aktif not`,
      status: computeNodeStatus(callsByNode.get('memory') ?? [], true, true),
      summary: (() => {
        const memCalls = callsByNode.get('memory') ?? [];
        const focus =
          memCalls.find((c) => c.status === 'running') ??
          memCalls[memCalls.length - 1];
        return focus ? summarizeToolCall(focus) : '';
      })(),
      toolCount: 3,
    },
    {
      id: 'model',
      x: 620,
      y: 96,
      label:
        activeProvider === 'copilot'
          ? 'Copilot Model'
          : isOrchestratorMode
            ? 'Üst Model'
            : 'LiteLLM Model',
      subtitle: truncate(activeModel || 'Varsayılan model', 24),
      status:
        llmPhase === 'waiting_approval'
          ? 'pending_approval'
          : llmPhase === 'error'
            ? 'error'
            : isBusy
              ? 'running'
              : 'completed',
      summary:
        llmPhase === 'streaming'
          ? 'Yanıt akıyor…'
          : llmPhase === 'thinking'
            ? 'Planlanıyor…'
            : llmPhase === 'calling_tools'
              ? `${activeRunningCount} araç aktif`
              : '',
      toolCount: 0,
    },
    {
      id: 'guard',
      x: 878,
      y: 96,
      label: DEFAULT_LABELS.guard.label,
      subtitle: approvalMode === 'auto' ? 'Otomatik mod' : 'Yazma onaylı',
      status:
        hasPendingApproval ||
        (callsByNode.get('guard') ?? []).some((c) => c.status === 'pending_approval')
          ? 'pending_approval'
          : computeNodeStatus(callsByNode.get('guard') ?? [], true, true),
      summary: (() => {
        if (hasPendingApproval) return 'Kullanıcı onayı bekleniyor';
        const gCalls = callsByNode.get('guard') ?? [];
        const focus =
          gCalls.find((c) => c.status === 'running') ?? gCalls[gCalls.length - 1];
        return focus ? summarizeToolCall(focus) : '';
      })(),
      toolCount: 1,
    },
  ];

  topSpecs.forEach((spec, idx) => {
    const w = 224;
    const h = 68;
    const nodeCalls = callsByNode.get(spec.id) ?? [];
    const activeCall = nodeCalls.find((c) => c.status === 'running') ?? null;
    const lastCall = nodeCalls.length > 0 ? nodeCalls[nodeCalls.length - 1] : null;
    const portX = spec.x;
    const portY = spec.y + h / 2;
    const curve = resolveWingCurve(hubCenter, 'top', portX, portY, idx, topSpecs.length);

    nodes.push({
      id: spec.id,
      label: spec.label,
      subtitle: spec.subtitle,
      wing: 'top',
      x: spec.x,
      y: spec.y,
      width: w,
      height: h,
      portX,
      portY,
      ...curve,
      status: spec.status,
      available: true,
      enabled: true,
      toolCount: spec.toolCount,
      calls: nodeCalls,
      activeCall,
      lastCall,
      summary: spec.summary,
      totalDurationMs: nodeCalls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0),
      isMostRecent: mostRecentNodeId === spec.id,
    });
  });

  // Helper to push left or right wing MCP server nodes
  const pushWing = (ids: string[], wing: 'left' | 'right', h: number, gap: number) => {
    const stackH = ids.length > 0 ? ids.length * h + (ids.length - 1) * gap : 0;
    const startY = hubCenter.y - stackH / 2 + h / 2;
    const centerX = wing === 'left' ? 162 : MAP_CANVAS_WIDTH - 162;

    ids.forEach((id, idx) => {
      const server = serverById.get(id);
      const nodeCalls = callsByNode.get(id) ?? [];
      const activeCall = nodeCalls.find((c) => c.status === 'running') ?? null;
      const pendingCall = nodeCalls.find((c) => c.status === 'pending_approval') ?? null;
      const lastCall = nodeCalls.length > 0 ? nodeCalls[nodeCalls.length - 1] : null;
      const fallback = DEFAULT_LABELS[id] ?? {
        label: server?.label ?? id,
        subtitle: server?.description ?? 'MCP Sunucusu',
      };

      const isEnabled = server ? server.enabled : true;
      const totalTools = server ? server.tools.length : 0;
      const enabledTools = server
        ? server.tools.filter((t) => t.enabled !== false).length
        : 0;
      const allToolsDisabled = Boolean(
        server && server.enabled && totalTools > 0 && enabledTools === 0,
      );
      const isAvailable = server
        ? server.availableForActiveProvider &&
          server.status !== 'unconfigured' &&
          server.status !== 'error' &&
          !allToolsDisabled
        : true;
      const status = computeNodeStatus(nodeCalls, isAvailable, isEnabled);
      const y = Math.round(startY + idx * (h + gap));
      const portX = wing === 'left' ? centerX + cardWidth / 2 : centerX - cardWidth / 2;
      const portY = y;
      const curve = resolveWingCurve(hubCenter, wing, portX, portY, idx, ids.length);
      const focusCall = activeCall ?? pendingCall ?? lastCall;

      const subtitle = server
        ? !server.enabled
          ? 'Devre dışı'
          : !server.availableForActiveProvider
            ? 'Copilot’ta kapalı'
            : server.status === 'unconfigured'
              ? 'Eksik .env'
              : server.status === 'error'
                ? 'Bağlantı hatası'
                : allToolsDisabled
                  ? 'Tüm araçlar kapalı'
                  : enabledTools < totalTools
                    ? `${enabledTools}/${totalTools} araç · Hazır`
                    : `${totalTools} araç · Hazır`
        : fallback.subtitle;

      nodes.push({
        id,
        label: fallback.label,
        subtitle,
        wing,
        x: centerX,
        y,
        width: cardWidth,
        height: h,
        portX,
        portY,
        ...curve,
        status,
        available: server ? server.availableForActiveProvider && !allToolsDisabled : true,
        enabled: isEnabled,
        serverStatus: server?.status,
        toolCount: server ? enabledTools : nodeCalls.length,
        calls: nodeCalls,
        activeCall,
        lastCall,
        summary: focusCall ? summarizeToolCall(focusCall) : '',
        totalDurationMs: nodeCalls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0),
        isMostRecent: mostRecentNodeId === id,
      });
    });
  };

  pushWing(leftIds, 'left', leftHeight, leftGap);
  pushWing(rightIds, 'right', rightHeight, rightGap);

  const subagentEdges: MapSubagentEdge[] = [];
  if (isOrchestratorMode) {
    const subCalls = callsByNode.get('subagent') ?? [];
    const runningSubagents = subCalls.filter((c) => c.status === 'running').length;
    const activeSub = subCalls.find((c) => c.status === 'running') ?? null;
    const lastSub = subCalls.length > 0 ? subCalls[subCalls.length - 1] : null;
    const focusSub = activeSub ?? lastSub;
    const subW = 248;
    const subH = 70;
    const subX = hubCenter.x;
    const subY = hubCenter.y + 205;
    const subPortX = subX;
    const subPortY = subY - subH / 2;
    const subCurve = resolveWingCurve(hubCenter, 'bottom', subPortX, subPortY, 0, 1);

    const subStatus = computeNodeStatus(subCalls, true, true);
    nodes.push({
      id: 'subagent',
      label: DEFAULT_LABELS.subagent.label,
      subtitle:
        runningSubagents > 0
          ? `${runningSubagents} paralel · ${truncate(effectiveSubModel, 18)}`
          : truncate(effectiveSubModel, 24),
      wing: 'bottom',
      x: subX,
      y: subY,
      width: subW,
      height: subH,
      portX: subPortX,
      portY: subPortY,
      ...subCurve,
      status: subStatus,
      available: true,
      enabled: true,
      toolCount: subCalls.length,
      calls: subCalls,
      activeCall: activeSub,
      lastCall: lastSub,
      summary: focusSub ? summarizeToolCall(focusSub) : '',
      totalDurationMs: subCalls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0),
      isMostRecent: mostRecentNodeId === 'subagent',
    });

    const childByTarget = new Map<string, ToolCallTrace[]>();
    for (const c of calls) {
      if (!c.parentToolCallId) continue;
      const targetId = mapToolCallToNodeId(c);
      if (targetId === 'subagent') continue;
      const list = childByTarget.get(targetId) ?? [];
      list.push(c);
      childByTarget.set(targetId, list);
    }

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    for (const [targetId, targetCalls] of childByTarget.entries()) {
      const targetNode = nodeById.get(targetId);
      if (!targetNode) continue;
      const startX =
        targetNode.wing === 'left'
          ? subX - subW / 2
          : targetNode.wing === 'right'
            ? subX + subW / 2
            : subX;
      const startY = targetNode.wing === 'top' ? subY - subH / 2 : subY;
      const endX = targetNode.portX;
      const endY = targetNode.portY;
      const cpX1 =
        targetNode.wing === 'left'
          ? startX - 90
          : targetNode.wing === 'right'
            ? startX + 90
            : startX;
      const cpY1 = startY;
      const cpX2 =
        targetNode.wing === 'left'
          ? endX + 90
          : targetNode.wing === 'right'
            ? endX - 90
            : endX;
      const cpY2 = endY;
      const status: MapNodeStatus = targetCalls.some((c) => c.status === 'running')
        ? 'running'
        : targetCalls.some((c) => c.status === 'error')
          ? 'error'
          : 'completed';
      subagentEdges.push({
        id: `subedge-${targetId}`,
        targetNodeId: targetId,
        curvePath: `M ${Math.round(startX)} ${Math.round(startY)} C ${Math.round(cpX1)} ${Math.round(cpY1)}, ${Math.round(cpX2)} ${Math.round(cpY2)}, ${Math.round(endX)} ${Math.round(endY)}`,
        status,
        callCount: targetCalls.length,
      });
    }
  }

  return {
    nodes,
    subagentEdges,
    orchestratorMode: isOrchestratorMode,
    orderedCalls: calls,
    activeRunningCount,
    completedCount,
    errorCount,
    hasPendingApproval:
      hasPendingApproval || calls.some((c) => c.status === 'pending_approval'),
    llmPhase,
    mostRecentCallId: mostRecentCall?.id ?? null,
    canvasWidth: MAP_CANVAS_WIDTH,
    canvasHeight,
    hubCenter,
  };
}
