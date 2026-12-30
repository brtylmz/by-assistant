import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, McpServerInfo, ToolCallTrace } from '@by-assistant/shared';
import {
  applyReplayStep,
  buildWorkflowMapSnapshot,
  createDemoToolCalls,
  cubicBezierPoint,
  extractToolCallsForScope,
  summarizeToolCall,
} from '../src/workflowMap.js';

function makeServer(
  id: string,
  overrides: Partial<McpServerInfo> = {},
): McpServerInfo {
  return {
    id,
    label: id.toUpperCase(),
    description: `${id} description`,
    enabled: true,
    copilotAllowed: true,
    availableForActiveProvider: true,
    status: 'connected',
    requiredEnvVars: [],
    missingEnvVars: [],
    tools: [
      {
        name: 'sample_tool',
        fullName: `${id}__sample_tool`,
        description: 'Sample tool',
        risk: 'read',
        enabled: true,
        inputSchema: { type: 'object' },
      },
    ],
    ...overrides,
  };
}

function makeCall(
  id: string,
  serverId: string,
  toolName: string,
  status: ToolCallTrace['status'],
  args: Record<string, unknown> = {},
  durationMs?: number,
): ToolCallTrace {
  return {
    id,
    serverId,
    serverLabel: serverId,
    toolName,
    risk: 'read',
    args,
    status,
    startedAt: new Date().toISOString(),
    durationMs,
  };
}

test('summarizeToolCall creates concise Turkish summaries and truncates long values', () => {
  assert.equal(
    summarizeToolCall(makeCall('1', 'jira', 'get_issue', 'running', { issueKey: 'APIGW-42' })),
    'Kart okunuyor: APIGW-42',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('2', 'opensearch', 'search_logs', 'running', { index: 'apigw-logs-*' }),
    ),
    'Log: apigw-logs-*',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('3', 'filesystem', 'read_file', 'completed', {
        path: 'C:\\repo\\services\\payment\\config.yaml',
      }),
    ),
    'Oku: config.yaml',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('4', 'terminal', 'run_command', 'running', {
        command: 'kubectl get pods -n apigw-production --all-namespaces --show-labels',
      }),
    ).length <= 44,
    true,
  );
  assert.equal(
    summarizeToolCall(
      makeCall('5', 'assistant', 'save_note', 'completed', { title: 'Prod cluster URL' }),
    ),
    'Not kaydet: Prod cluster URL',
  );
  assert.equal(
    summarizeToolCall(makeCall('6', 'custom', 'sync_cache_items', 'completed', {})),
    'sync cache items',
  );
  assert.equal(
    summarizeToolCall(makeCall('7', 'browser', 'wait_for', 'running', { selector: '#grid' })),
    'Bekle: #grid',
  );
  assert.equal(
    summarizeToolCall(makeCall('8', 'browser', 'scroll', 'running', { direction: 'bottom' })),
    'Sona in',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('9', 'browser', 'batch_actions', 'running', {
        actions: [{ action: 'fill' }, { action: 'click' }],
      }),
    ),
    'Toplu işlem (2 adım)',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('10', 'desktop', 'launch_app', 'running', { target: 'im:<sip:ali@sirket.com>' }),
    ),
    'Aç: im:<sip:ali@sirket.com>',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('11', 'desktop', 'wait_for_window', 'running', { title_contains: 'Skype' }),
    ),
    'Bekle: Skype',
  );
  assert.equal(
    summarizeToolCall(makeCall('12', 'desktop', 'send_keys', 'completed', { keys: 'Ctrl+S' })),
    'Tuş: Ctrl+S',
  );
  assert.equal(
    summarizeToolCall(makeCall('13', 'desktop', 'scroll', 'completed', { direction: 'up' })),
    'Yukarı kaydır',
  );
  assert.equal(
    summarizeToolCall(
      makeCall('14', 'desktop', 'batch_actions', 'completed', {
        actions: [{ action: 'focus_window' }, { action: 'type_text' }, { action: 'send_keys' }],
      }),
    ),
    'Toplu işlem (3 adım)',
  );
});

test('cubicBezierPoint accurately evaluates start, midpoint, and end coordinates', () => {
  const p0 = { x: 0, y: 0 };
  const p1 = { x: 0, y: 100 };
  const p2 = { x: 100, y: 100 };
  const p3 = { x: 100, y: 0 };

  assert.deepEqual(cubicBezierPoint(p0, p1, p2, p3, 0), p0);
  assert.deepEqual(cubicBezierPoint(p0, p1, p2, p3, 1), p3);
  const mid = cubicBezierPoint(p0, p1, p2, p3, 0.5);
  assert.equal(mid.x, 50);
  assert.equal(mid.y, 75);
});

test('extractToolCallsForScope isolates latest turn vs entire conversation', () => {
  const call1 = makeCall('c1', 'jira', 'get_team_tickets', 'completed', {}, 120);
  const call2 = makeCall('c2', 'opensearch', 'search_logs', 'completed', {}, 240);
  const call3 = makeCall('c3', 'gitlab', 'get_repo_file', 'running', {});

  const messages: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'q1', createdAt: new Date().toISOString() },
    {
      id: 'm2',
      role: 'assistant',
      content: 'a1',
      createdAt: new Date().toISOString(),
      toolCalls: [call1],
    },
    { id: 'm3', role: 'user', content: 'q2', createdAt: new Date().toISOString() },
    {
      id: 'm4',
      role: 'assistant',
      content: 'a2',
      createdAt: new Date().toISOString(),
      toolCalls: [call2],
    },
  ];

  // Without streaming, 'turn' picks latest assistant message with toolCalls
  assert.deepEqual(
    extractToolCallsForScope(messages, null, 'turn').map((c) => c.id),
    ['c2'],
  );

  // While streaming, 'turn' reflects live streaming message toolCalls
  const streaming: ChatMessage = {
    id: 'ms',
    role: 'assistant',
    content: '',
    createdAt: new Date().toISOString(),
    toolCalls: [call3],
  };
  assert.deepEqual(
    extractToolCallsForScope(messages, streaming, 'turn').map((c) => c.id),
    ['c3'],
  );

  // 'conversation' flattens all historical and live tool calls in order
  assert.deepEqual(
    extractToolCallsForScope(messages, streaming, 'conversation').map((c) => c.id),
    ['c1', 'c2', 'c3'],
  );
});

test('buildWorkflowMapSnapshot reflects active, visited, approval, error, and disabled nodes with valid geometry', () => {
  const servers: McpServerInfo[] = [
    makeServer('filesystem'),
    makeServer('terminal'),
    makeServer('browser'),
    makeServer('desktop'),
    makeServer('jira'),
    makeServer('confluence', { enabled: false }),
    makeServer('gitlab'),
    makeServer('concourse'),
    makeServer('opensearch'),
    makeServer('influxdb', { status: 'unconfigured', missingEnvVars: ['INFLUXDB_BASE_URL'] }),
    makeServer('outlook'),
    makeServer('custom_apigw'),
  ];

  const calls: ToolCallTrace[] = [
    makeCall('1', 'jira', 'get_team_tickets', 'completed', {}, 320),
    makeCall('2', 'opensearch', 'search_logs', 'running', { index: 'apigw-logs-*' }),
    makeCall('3', 'gitlab', 'get_repo_file', 'error', { file_path: 'routes.yaml' }, 150),
    makeCall('4', 'assistant', 'save_note', 'completed', { title: 'Test notu' }, 40),
    makeCall('5', 'assistant', 'ask_user', 'pending_approval', { question: 'Devam edelim mi?' }),
  ];

  const snap = buildWorkflowMapSnapshot({
    servers,
    calls,
    activeProvider: 'litellm',
    activeModel: 'gpt-4o',
    approvalMode: 'ask',
    isBusy: true,
    isStreamingText: false,
    hasPendingApproval: true,
    activeNotesCount: 4,
  });

  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('jira')?.status, 'completed');
  assert.equal(byId.get('opensearch')?.status, 'running');
  assert.equal(byId.get('gitlab')?.status, 'error');
  assert.equal(byId.get('confluence')?.status, 'disabled');
  assert.equal(byId.get('influxdb')?.status, 'disabled');
  assert.equal(byId.get('filesystem')?.status, 'idle');
  assert.equal(byId.get('memory')?.status, 'completed');
  assert.equal(byId.get('guard')?.status, 'pending_approval');
  assert.equal(byId.get('guard')?.isMostRecent, true);
  assert.equal(byId.get('custom_apigw')?.wing, 'right');

  assert.equal(snap.activeRunningCount, 1);
  assert.equal(snap.completedCount, 2);
  assert.equal(snap.errorCount, 1);
  assert.equal(snap.hasPendingApproval, true);
  assert.equal(snap.llmPhase, 'waiting_approval');
  assert.equal(snap.mostRecentCallId, '5');

  // Dynamic height accommodates >7 right wing nodes
  assert.ok(snap.canvasHeight > 760);

  for (const node of snap.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
    assert.ok(Number.isFinite(node.labelPoint.x) && Number.isFinite(node.labelPoint.y));
    assert.match(node.curvePath, /^M -?\d+ -?\d+ C -?\d+ -?\d+, -?\d+ -?\d+, -?\d+ -?\d+$/);
  }
});

test('applyReplayStep and createDemoToolCalls step cleanly through workflow execution', () => {
  const demo = createDemoToolCalls();
  assert.equal(demo.length, 5);

  const step0 = applyReplayStep(demo, 0);
  assert.equal(step0.length, 1);
  assert.equal(step0[0].status, 'running');

  const step2 = applyReplayStep(demo, 2);
  assert.equal(step2.length, 3);
  assert.equal(step2[0].status, 'completed');
  assert.equal(step2[1].status, 'completed');
  assert.equal(step2[2].status, 'running');

  const full = applyReplayStep(demo, null);
  assert.equal(full.length, 5);
  assert.ok(full.every((c) => c.status === 'completed'));
});

test('buildWorkflowMapSnapshot reflects partially and fully disabled MCP tools', () => {
  const servers: McpServerInfo[] = [
    makeServer('gitlab', {
      tools: [
        {
          name: 'search_projects',
          fullName: 'gitlab__search_projects',
          description: 'Search',
          risk: 'read',
          enabled: true,
          inputSchema: { type: 'object' },
        },
        {
          name: 'get_project',
          fullName: 'gitlab__get_project',
          description: 'Get project',
          risk: 'read',
          enabled: false,
          inputSchema: { type: 'object' },
        },
      ],
    }),
    makeServer('outlook', {
      tools: [
        {
          name: 'search_emails',
          fullName: 'outlook__search_emails',
          description: 'Search emails',
          risk: 'read',
          enabled: false,
          inputSchema: { type: 'object' },
        },
      ],
    }),
  ];

  const snap = buildWorkflowMapSnapshot({
    servers,
    calls: [],
    activeProvider: 'litellm',
    activeModel: 'gpt-4o',
    approvalMode: 'ask',
    isBusy: false,
    isStreamingText: false,
    hasPendingApproval: false,
    activeNotesCount: 0,
  });

  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('gitlab')?.subtitle, '1/2 araç · Hazır');
  assert.equal(byId.get('gitlab')?.toolCount, 1);
  assert.equal(byId.get('gitlab')?.status, 'idle');

  assert.equal(byId.get('outlook')?.subtitle, 'Tüm araçlar kapalı');
  assert.equal(byId.get('outlook')?.toolCount, 0);
  assert.equal(byId.get('outlook')?.status, 'disabled');
});

test('buildWorkflowMapSnapshot renders orchestrator subagent node and delegated MCP edges', () => {
  const servers = [
    makeServer('opensearch', {
      label: 'OpenSearch',
      tools: [
        {
          name: 'search_logs',
          fullName: 'opensearch__search_logs',
          description: 'Search logs',
          risk: 'read',
          enabled: true,
          inputSchema: { type: 'object' },
        },
      ],
    }),
  ];

  const now = new Date().toISOString();
  const snap = buildWorkflowMapSnapshot({
    servers,
    calls: [
      {
        id: 'sub-1',
        serverId: 'subagent',
        serverLabel: 'Alt Ajan',
        toolName: 'delegate_task',
        risk: 'read',
        args: { role: 'Log Araştırmacısı', task: '5xx hatalarını özetle' },
        status: 'running',
        startedAt: now,
        actorModel: 'gpt-4o-mini',
        subagentRole: 'Log Araştırmacısı',
      },
      {
        id: 'sub-1::os-1',
        serverId: 'opensearch',
        serverLabel: 'OpenSearch',
        toolName: 'search_logs',
        risk: 'read',
        args: { query: 'status:500' },
        status: 'running',
        startedAt: now,
        parentToolCallId: 'sub-1',
        actorModel: 'gpt-4o-mini',
        subagentRole: 'Log Araştırmacısı',
      },
    ],
    activeProvider: 'litellm',
    activeModel: 'gpt-4o',
    agentMode: 'orchestrator',
    subagentModel: 'gpt-4o-mini',
    approvalMode: 'ask',
    isBusy: true,
    isStreamingText: false,
    hasPendingApproval: false,
    activeNotesCount: 0,
  });

  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  assert.equal(snap.orchestratorMode, true);
  assert.equal(byId.get('model')?.label, 'Üst Model');
  const subNode = byId.get('subagent');
  assert.ok(subNode);
  assert.equal(subNode.wing, 'bottom');
  assert.equal(subNode.status, 'running');
  assert.equal(snap.subagentEdges?.length, 1);
  assert.equal(snap.subagentEdges?.[0]?.targetNodeId, 'opensearch');
  assert.equal(snap.subagentEdges?.[0]?.status, 'running');
});
