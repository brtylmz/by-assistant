import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import type { ChatStreamEvent } from '@by-assistant/shared';
import { ApprovalManager } from '../src/agent/approvalManager.js';
import {
  buildCopilotCliArgs,
  buildCopilotMcpConfigJson,
  buildCopilotSpawnSpec,
  isCopilotPermissionDenied,
  parseCopilotJsonLine,
  runCopilotCliTurn,
} from '../src/agent/copilot.js';
import { parseLiteLLMStream } from '../src/agent/litellm.js';
import {
  AgentOrchestrator,
  buildBoundedHistoryMessages,
  compactToolMessagesForIteration,
} from '../src/agent/orchestrator.js';
import {
  buildSystemPrompt,
  detectRelevantCategories,
  selectNotesForContext,
} from '../src/agent/promptBuilder.js';
import { createApp } from '../src/app.js';
import {
  clearCopilotCliCache,
  detectCopilotCli,
  getAgentRuntimeConfig,
  parseModelSelection,
} from '../src/env.js';
import { buildIsolatedMcpEnv, McpManager } from '../src/mcp/manager.js';
import {
  buildWindowsCredentialScript,
  CredentialManager,
  EncryptedFileCredentialBackend,
  WindowsCredentialManagerBackend,
} from '../src/security/credentialManager.js';
import { DataStore } from '../src/store/dataStore.js';

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
}

test('parseLiteLLMStream parses fragmented text deltas and tool_calls', async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"Merhaba "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"dünya"}}]}\n',
    '\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"jira__get_","arguments":"{\\"jql\\":\\""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"issue","arguments":"APIGW-1\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ];

  const deltas: string[] = [];
  const result = await parseLiteLLMStream(streamFromChunks(chunks), (d) =>
    deltas.push(d),
  );

  assert.equal(deltas.join(''), 'Merhaba dünya');
  assert.equal(result.content, 'Merhaba dünya');
  assert.equal(result.finishReason, 'tool_calls');
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].id, 'call_1');
  assert.equal(result.toolCalls[0].function.name, 'jira__get_issue');
  assert.equal(result.toolCalls[0].function.arguments, '{"jql":"APIGW-1"}');
});

test('parseLiteLLMStream falls back cleanly when upstream returns plain JSON', async () => {
  const jsonBody = JSON.stringify({
    choices: [
      {
        message: { role: 'assistant', content: 'JSON fallback yanıtı' },
        finish_reason: 'stop',
      },
    ],
  });
  const deltas: string[] = [];
  const result = await parseLiteLLMStream(streamFromChunks([jsonBody]), (d) => deltas.push(d));
  assert.equal(result.content, 'JSON fallback yanıtı');
  assert.equal(deltas.join(''), 'JSON fallback yanıtı');
});

test('DataStore persists settings, notes CRUD, and conversations atomically', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-store-'));
  try {
    const store = new DataStore(tmpDir, 'gpt-4o');
    await store.init();

    const note = await store.createNote({
      title: 'Clone Dizinim',
      category: 'local_git',
      content: '~/works/apigw',
      enabled: true,
    });
    await store.updateSettings({ approvalMode: 'auto', activeModel: 'claude-3-5-sonnet' });
    await store.setMcpServerEnabled('desktop', false);

    const conv = await store.createConversation('İlk Test');
    await store.appendMessage(
      conv.id,
      {
        id: 'm1',
        role: 'user',
        content: 'APIGW ticketlarını getir',
        createdAt: new Date().toISOString(),
      },
      'APIGW ticketlarını getir',
    );

    // Reload from disk in a fresh DataStore instance
    const reloaded = new DataStore(tmpDir, 'gpt-4o');
    await reloaded.init();
    assert.equal(reloaded.getSettings().approvalMode, 'auto');
    assert.equal(reloaded.getSettings().activeModel, 'claude-3-5-sonnet');
    assert.deepEqual(reloaded.getDisabledMcpServers(), ['desktop']);
    assert.ok(reloaded.getActiveNotes().some((n) => n.id === note.id));
    assert.equal(reloaded.getConversation(conv.id)?.messages.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ApprovalManager resolves approve and reject decisions', async () => {
  const mgr = new ApprovalManager(5_000);
  const p1 = mgr.requestApproval('run-1', 'app-1');
  assert.equal(
    mgr.resolveApproval('run-1', 'app-1', { approved: true, switchToAuto: true }),
    true,
  );
  const res1 = await p1;
  assert.equal(res1.approved, true);
  assert.equal(res1.switchToAuto, true);

  const p2 = mgr.requestApproval('run-2', 'app-2');
  mgr.cancelRunApprovals('run-2', 'İptal');
  const res2 = await p2;
  assert.equal(res2.approved, false);
  assert.equal(res2.reason, 'İptal');
});

test('Express API smoke test serves health, settings, notes, and mcp servers', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-api-'));
  const store = new DataStore(tmpDir, 'gpt-4o');
  await store.init();
  const mcpManager = new McpManager();
  await mcpManager.initAll();

  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean };
    assert.equal(healthJson.ok, true);

    const mcpRes = await fetch(`${baseUrl}/api/mcp/servers`);
    assert.equal(mcpRes.status, 200);
    const mcpJson = (await mcpRes.json()) as {
      servers: Array<{ id: string; tools: Array<{ name: string; risk: string }> }>;
    };
    const ids = mcpJson.servers.map((s) => s.id);
    for (const expectedId of ['filesystem', 'jira', 'confluence', 'gitlab', 'opensearch', 'influxdb', 'terminal', 'outlook', 'browser', 'desktop']) {
      assert.ok(ids.includes(expectedId), `Missing server ${expectedId}`);
    }
    const outlookServer = mcpJson.servers.find((s) => s.id === 'outlook');
    assert.ok(outlookServer);
    assert.ok(outlookServer.tools.every((t) => t.risk === 'read'));

    const confluenceServer = mcpJson.servers.find((s) => s.id === 'confluence');
    assert.ok(confluenceServer);
    assert.equal(confluenceServer.tools.find((t) => t.name === 'search_pages')?.risk, 'read');
    assert.equal(confluenceServer.tools.find((t) => t.name === 'get_page')?.risk, 'read');
    assert.equal(confluenceServer.tools.find((t) => t.name === 'create_page')?.risk, 'write');
    assert.equal(confluenceServer.tools.find((t) => t.name === 'update_page')?.risk, 'write');

    const jiraServer = mcpJson.servers.find((s) => s.id === 'jira');
    assert.ok(jiraServer);
    assert.equal(jiraServer.tools.find((t) => t.name === 'get_issue_transitions')?.risk, 'read');
    assert.equal(jiraServer.tools.find((t) => t.name === 'list_boards')?.risk, 'read');
    assert.equal(jiraServer.tools.find((t) => t.name === 'transition_issue')?.risk, 'write');
    assert.equal(jiraServer.tools.find((t) => t.name === 'update_issue')?.risk, 'write');
    assert.equal(jiraServer.tools.find((t) => t.name === 'move_issues_to_sprint')?.risk, 'write');
    assert.equal(jiraServer.tools.find((t) => t.name === 'move_issues_to_backlog')?.risk, 'write');

    const browserServer = mcpJson.servers.find((s) => s.id === 'browser');
    assert.ok(browserServer);
    assert.equal(browserServer.tools.find((t) => t.name === 'open_page')?.risk, 'read');
    assert.equal(browserServer.tools.find((t) => t.name === 'get_page_snapshot')?.risk, 'read');
    assert.equal(browserServer.tools.find((t) => t.name === 'wait_for')?.risk, 'read');
    assert.equal(browserServer.tools.find((t) => t.name === 'scroll')?.risk, 'read');
    assert.equal(browserServer.tools.find((t) => t.name === 'click')?.risk, 'write');
    assert.equal(browserServer.tools.find((t) => t.name === 'fill')?.risk, 'write');
    assert.equal(browserServer.tools.find((t) => t.name === 'batch_actions')?.risk, 'write');

    const desktopServer = mcpJson.servers.find((s) => s.id === 'desktop');
    assert.ok(desktopServer);
    assert.equal(desktopServer.tools.find((t) => t.name === 'list_windows')?.risk, 'read');
    assert.equal(desktopServer.tools.find((t) => t.name === 'wait_for_window')?.risk, 'read');
    assert.equal(desktopServer.tools.find((t) => t.name === 'inspect_window')?.risk, 'read');
    assert.equal(desktopServer.tools.find((t) => t.name === 'capture_screenshot')?.risk, 'read');
    assert.equal(desktopServer.tools.find((t) => t.name === 'launch_app')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'focus_window')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'click_element')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'type_text')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'send_keys')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'scroll')?.risk, 'write');
    assert.equal(desktopServer.tools.find((t) => t.name === 'batch_actions')?.risk, 'write');

    const disableRes = await fetch(`${baseUrl}/api/mcp/servers/desktop/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    const disabledJson = (await disableRes.json()) as {
      server: { enabled: boolean; status: string; tools: unknown[] };
    };
    assert.equal(disabledJson.server.enabled, false);
    assert.equal(disabledJson.server.status, 'disabled');
    assert.equal(disabledJson.server.tools.length, 0);
    assert.equal(
      mcpManager.getAllTools().some((t) => t.serverId === 'desktop'),
      false,
    );

    const enableRes = await fetch(`${baseUrl}/api/mcp/servers/desktop/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableRes.status, 200);
    const enabledJson = (await enableRes.json()) as {
      server: { enabled: boolean; status: string; tools: unknown[] };
    };
    assert.equal(enabledJson.server.enabled, true);
    assert.equal(enabledJson.server.status, 'connected');
    assert.ok(enabledJson.server.tools.length > 0);
    assert.equal(
      mcpManager.getAllTools().some((t) => t.serverId === 'desktop'),
      true,
    );

    const noteRes = await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API Smoke Note',
        category: 'apigw',
        content: 'index=apigw-*',
        enabled: true,
      }),
    });
    assert.equal(noteRes.status, 201);
  } finally {
    await mcpManager.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/chat streams SSE events end-to-end without premature close cancellation', async () => {
  const mockLiteLLM = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.write('data: {"choices":[{"delta":{"content":"Selam! "}}]}\n\n');
      setTimeout(() => {
        res.write(
          'data: {"choices":[{"delta":{"content":"Nasıl yardımcı olabilirim?"},"finish_reason":"stop"}]}\n\n',
        );
        res.write('data: [DONE]\n\n');
        res.end();
      }, 40);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => mockLiteLLM.listen(0, '127.0.0.1', resolve));
  const llmAddr = mockLiteLLM.address();
  const llmPort = typeof llmAddr === 'object' && llmAddr ? llmAddr.port : 0;

  const prevBase = process.env.LITELLM_BASE_URL;
  const prevKey = process.env.LITELLM_API_KEY;
  process.env.LITELLM_BASE_URL = `http://127.0.0.1:${llmPort}`;
  process.env.LITELLM_API_KEY = 'sk-test';

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-chat-'));
  const store = new DataStore(tmpDir, 'test-model');
  await store.init();
  const mcpManager = new McpManager();
  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const conv = await store.createConversation();
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: conv.id, message: 'selam' }),
    });
    assert.equal(res.status, 200);
    const rawSse = await res.text();
    const events = rawSse
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5).trim()) as { type: string; delta?: string; message?: { content: string } });

    assert.ok(events.some((e) => e.type === 'run_started'), 'expected run_started event');
    const textCombined = events
      .filter((e) => e.type === 'text_delta')
      .map((e) => e.delta)
      .join('');
    assert.equal(textCombined, 'Selam! Nasıl yardımcı olabilirim?');
    const doneEvt = events.find((e) => e.type === 'done');
    assert.ok(doneEvt, 'expected done event');
    assert.equal(doneEvt?.message?.content, 'Selam! Nasıl yardımcı olabilirim?');
  } finally {
    if (prevBase === undefined) delete process.env.LITELLM_BASE_URL;
    else process.env.LITELLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LITELLM_API_KEY;
    else process.env.LITELLM_API_KEY = prevKey;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockLiteLLM.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('getAgentRuntimeConfig provides generous defaults and respects env overrides', () => {
  const prevLlm = process.env.LITELLM_TIMEOUT_MS;
  const prevMcp = process.env.MCP_TOOL_TIMEOUT_MS;
  const prevIter = process.env.AGENT_MAX_ITERATIONS;
  const prevApp = process.env.APPROVAL_TIMEOUT_MS;

  try {
    delete process.env.LITELLM_TIMEOUT_MS;
    delete process.env.MCP_TOOL_TIMEOUT_MS;
    delete process.env.AGENT_MAX_ITERATIONS;
    delete process.env.APPROVAL_TIMEOUT_MS;

    const defaults = getAgentRuntimeConfig();
    assert.equal(defaults.litellmTimeoutMs, 600_000);
    assert.equal(defaults.mcpToolTimeoutMs, 300_000);
    assert.equal(defaults.maxIterations, 40);
    assert.equal(defaults.approvalTimeoutMs, 1_800_000);

    process.env.LITELLM_TIMEOUT_MS = '900000';
    process.env.MCP_TOOL_TIMEOUT_MS = '450000';
    process.env.AGENT_MAX_ITERATIONS = '60';
    process.env.APPROVAL_TIMEOUT_MS = '3600000';

    const custom = getAgentRuntimeConfig();
    assert.equal(custom.litellmTimeoutMs, 900_000);
    assert.equal(custom.mcpToolTimeoutMs, 450_000);
    assert.equal(custom.maxIterations, 60);
    assert.equal(custom.approvalTimeoutMs, 3_600_000);
  } finally {
    if (prevLlm === undefined) delete process.env.LITELLM_TIMEOUT_MS;
    else process.env.LITELLM_TIMEOUT_MS = prevLlm;
    if (prevMcp === undefined) delete process.env.MCP_TOOL_TIMEOUT_MS;
    else process.env.MCP_TOOL_TIMEOUT_MS = prevMcp;
    if (prevIter === undefined) delete process.env.AGENT_MAX_ITERATIONS;
    else process.env.AGENT_MAX_ITERATIONS = prevIter;
    if (prevApp === undefined) delete process.env.APPROVAL_TIMEOUT_MS;
    else process.env.APPROVAL_TIMEOUT_MS = prevApp;
  }
});

test('DataStore upsertNote deduplicates, appends, searches, and persists self-learned notes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-memory-'));
  try {
    const store = new DataStore(tmpDir, 'gpt-4o');
    await store.init();
    assert.equal(store.getSettings().autoLearn, true);

    await store.updateSettings({ autoLearn: false });
    assert.equal(store.getSettings().autoLearn, false);

    const first = await store.upsertNote({
      title: 'Payment API Bilgileri',
      category: 'services',
      content: '- **Repo**: group/payment-api',
      tags: ['payment-api', 'prod'],
      source: 'assistant',
    });
    assert.equal(first.action, 'created');
    assert.equal(first.note.source, 'assistant');

    const second = await store.upsertNote({
      title: 'payment api bilgileri',
      category: 'services',
      content: '- **Owner**: Ödeme Ekibi',
      tags: ['owner'],
      mode: 'append',
    });
    assert.equal(second.action, 'updated');
    assert.equal(second.note.id, first.note.id);
    assert.match(second.note.content, /Repo/);
    assert.match(second.note.content, /Owner/);
    assert.deepEqual(second.note.tags, ['payment-api', 'prod', 'owner']);

    const byTag = store.searchNotes({ tags: ['OWNER'] });
    assert.equal(byTag.length, 1);
    assert.equal(byTag[0].id, first.note.id);

    const byQuery = store.searchNotes({ category: 'services', query: 'payment' });
    assert.equal(byQuery.length, 1);

    const reloaded = new DataStore(tmpDir, 'gpt-4o');
    await reloaded.init();
    assert.equal(reloaded.getSettings().autoLearn, false);
    assert.equal(reloaded.searchNotes({ query: 'Ödeme' }).length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('detectRelevantCategories and selectNotesForContext inject matching category notes selectively', () => {
  const cats = detectRelevantCategories('API Gateway OpenSearch 5xx loglarını incele');
  assert.ok(cats.has('apigw'));
  assert.equal(cats.has('outlook'), false);

  const manyNotes = Array.from({ length: 16 }, (_, idx) => ({
    id: `n-${idx}`,
    title: idx === 0 ? 'Kritik Kural' : idx === 1 ? 'APIGW Index Alanları' : `Genel Not ${idx}`,
    category: (idx === 1 ? 'apigw' : idx === 2 ? 'jira' : 'outlook') as
      | 'apigw'
      | 'jira'
      | 'outlook',
    content: idx === 1 ? '- status.keyword alanı' : `Detay içerik ${idx}`,
    enabled: true,
    pinned: idx === 0,
    tags: idx === 1 ? ['opensearch'] : [],
    updatedAt: new Date().toISOString(),
  }));

  const selected = selectNotesForContext(manyNotes, 'OpenSearch gateway 5xx');
  const fullIds = new Set(selected.fullNotes.map((n) => n.id));
  assert.ok(fullIds.has('n-0'), 'pinned note must always be in fullNotes');
  assert.ok(fullIds.has('n-1'), 'apigw category note must be in fullNotes');
  assert.equal(fullIds.has('n-2'), false, 'unrelated jira note should be indexed only');
  assert.ok(selected.indexOnlyNotes.some((n) => n.id === 'n-2'));
});

test('Copilot CLI helpers parse model selection, JSONL events, and build filtered MCP config', () => {
  assert.deepEqual(parseModelSelection('gpt-4o'), {
    provider: 'litellm',
    model: 'gpt-4o',
  });
  assert.deepEqual(parseModelSelection('copilot:claude-sonnet-4.5'), {
    provider: 'copilot',
    model: 'claude-sonnet-4.5',
  });

  const deltaEvt = parseCopilotJsonLine(
    '{"type":"assistant.message_delta","data":{"deltaContent":"Selam "}}',
  );
  assert.deepEqual(deltaEvt, { kind: 'text_delta', delta: 'Selam ' });

  const startEvt = parseCopilotJsonLine(
    '{"type":"tool.execution_start","data":{"toolCallId":"t1","toolName":"filesystem__read_file","arguments":{"path":"/tmp/a.txt"}}}',
  );
  assert.deepEqual(startEvt, {
    kind: 'tool_start',
    toolCallId: 't1',
    toolName: 'filesystem__read_file',
    args: { path: '/tmp/a.txt' },
  });

  const doneEvt = parseCopilotJsonLine(
    '{"type":"tool.execution_complete","data":{"toolCallId":"t1","success":true,"result":"ok"}}',
  );
  assert.deepEqual(doneEvt, {
    kind: 'tool_result',
    toolCallId: 't1',
    success: true,
    result: 'ok',
    error: undefined,
  });

  const mcpJson = buildCopilotMcpConfigJson([
    {
      id: 'filesystem',
      label: 'FS',
      description: '',
      command: 'node',
      args: ['fs.js'],
      requiredEnvVars: [],
      readTools: ['read_file'],
      writeTools: [],
      defaultRisk: 'read',
    },
  ]);
  assert.deepEqual(Object.keys(mcpJson.mcpServers), ['filesystem']);
  assert.equal(mcpJson.mcpServers.filesystem.type, 'local');
});

test('Switching to Copilot model restricts on-prem MCP servers and supports per-server Copilot access toggle', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-copilot-'));
  const store = new DataStore(tmpDir, 'gpt-4o');
  await store.init();
  const mcpManager = new McpManager();
  await mcpManager.initAll();

  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Switch active model to Copilot
    const setModelRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activeModel: 'copilot:gpt-5' }),
    });
    assert.equal(setModelRes.status, 200);

    const mcpRes = await fetch(`${baseUrl}/api/mcp/servers`);
    const mcpJson = (await mcpRes.json()) as {
      activeProvider: string;
      servers: Array<{
        id: string;
        copilotAllowed: boolean;
        availableForActiveProvider: boolean;
      }>;
    };
    assert.equal(mcpJson.activeProvider, 'copilot');
    assert.equal(
      mcpJson.servers.find((s) => s.id === 'filesystem')?.availableForActiveProvider,
      true,
    );
    assert.equal(
      mcpJson.servers.find((s) => s.id === 'jira')?.availableForActiveProvider,
      false,
    );

    // Explicitly allow Jira for Copilot
    const allowRes = await fetch(`${baseUrl}/api/mcp/servers/jira/copilot-access`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed: true }),
    });
    assert.equal(allowRes.status, 200);
    const allowJson = (await allowRes.json()) as {
      server: { id: string; copilotAllowed: boolean; availableForActiveProvider: boolean };
    };
    assert.equal(allowJson.server.copilotAllowed, true);
    assert.equal(allowJson.server.availableForActiveProvider, true);
  } finally {
    await mcpManager.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Copilot CLI permission helpers build allow flags and detect interactive denials', () => {
  const safeArgs = buildCopilotCliArgs({
    model: 'gpt-5',
    allowAll: false,
  });
  assert.equal(safeArgs.includes('-p'), false);
  assert.equal(safeArgs.includes('--prompt'), false);
  assert.equal(safeArgs.includes('--allow-all-tools'), false);
  assert.equal(safeArgs.includes('--allow-all-paths'), false);
  assert.equal(safeArgs.includes('--allow-all-urls'), false);

  const fullArgs = buildCopilotCliArgs({
    model: 'gpt-5',
    allowAll: true,
    tempConfigPath: '/tmp/mcp.json',
  });
  assert.equal(fullArgs.includes('-p'), false);
  assert.equal(fullArgs.includes('--prompt'), false);
  assert.ok(fullArgs.includes('--allow-all-tools'));
  assert.ok(fullArgs.includes('--allow-all-paths'));
  assert.ok(fullArgs.includes('--allow-all-urls'));
  assert.ok(fullArgs.includes('--additional-mcp-config'));
  assert.ok(fullArgs.includes('@/tmp/mcp.json'));

  const cmdArgs = buildCopilotCliArgs({
    model: 'gpt-5',
    allowAll: true,
    tempConfigPath: 'C:\\Temp Folder\\mcp config.json',
  });
  const winCmdSpec = buildCopilotSpawnSpec(
    'C:\\Users\\Berat Yilmaz\\AppData\\Roaming\\npm\\copilot.cmd',
    cmdArgs,
    'win32',
    'C:\\Windows\\System32\\cmd.exe',
  );
  assert.equal(winCmdSpec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(winCmdSpec.windowsVerbatimArguments, true);
  assert.deepEqual(winCmdSpec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(
    winCmdSpec.args[3],
    /^""C:\\Users\\Berat Yilmaz\\AppData\\Roaming\\npm\\copilot\.cmd" .* "@C:\\Temp Folder\\mcp config\.json""$/,
  );

  const winExeSpec = buildCopilotSpawnSpec(
    'C:\\Tools\\copilot.exe',
    fullArgs,
    'win32',
  );
  assert.equal(winExeSpec.command, 'C:\\Tools\\copilot.exe');
  assert.deepEqual(winExeSpec.args, fullArgs);
  assert.equal(winExeSpec.windowsVerbatimArguments, undefined);

  const linuxSpec = buildCopilotSpawnSpec('/usr/local/bin/copilot', fullArgs, 'linux');
  assert.equal(linuxSpec.command, '/usr/local/bin/copilot');
  assert.deepEqual(linuxSpec.args, fullArgs);
  assert.equal(linuxSpec.windowsVerbatimArguments, undefined);

  assert.equal(
    detectCopilotCli(
      {},
      () => 'C:\\Users\\user\\AppData\\Roaming\\npm\\copilot\r\nC:\\Users\\user\\AppData\\Roaming\\npm\\copilot.cmd\r\n',
      'win32',
    ),
    'C:\\Users\\user\\AppData\\Roaming\\npm\\copilot.cmd',
  );
  assert.equal(
    detectCopilotCli(
      {},
      () =>
        'C:\\Users\\user\\AppData\\Roaming\\npm\\copilot\r\n' +
        'C:\\Users\\user\\AppData\\Roaming\\npm\\copilot.cmd\r\n' +
        'C:\\Users\\user\\AppData\\Local\\Programs\\copilot.exe\r\n',
      'win32',
    ),
    'C:\\Users\\user\\AppData\\Local\\Programs\\copilot.exe',
  );

  assert.equal(
    isCopilotPermissionDenied(
      'Permission denied because no interactive user response was available. Retry in an interactive session so the user can approve it',
    ),
    true,
  );
  assert.equal(isCopilotPermissionDenied('Normal başarılı yanıt'), false);
});

test('Copilot CLI triggers UI approval on permission denial in ask mode and retries with full permissions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-copilot-perm-'));
  const mockCliPath = path.join(tmpDir, 'mock-copilot.mjs');
  const invocationLogPath = path.join(tmpDir, 'invocations.jsonl');

  const mockScript = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdinText = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(invocationLogPath)}, JSON.stringify({ args, stdin: stdinText }) + '\\n');
const hasAll =
  args.includes('--allow-all-tools') &&
  args.includes('--allow-all-paths') &&
  args.includes('--allow-all-urls');
if (!hasAll) {
  console.log(JSON.stringify({
    type: 'assistant.message',
    data: { content: 'Permission denied because no interactive user response was available. Retry in an interactive session so the user can approve it.' }
  }));
  process.exit(1);
}
console.log(JSON.stringify({
  type: 'assistant.message_delta',
  data: { deltaContent: 'Copilot izinlerle başarıyla tamamladı.' }
}));
`;

  await fs.writeFile(mockCliPath, mockScript, 'utf8');
  await fs.chmod(mockCliPath, 0o755);

  const prevCliPath = process.env.COPILOT_CLI_PATH;
  const prevEnabled = process.env.COPILOT_ENABLED;
  const prevAllowAll = process.env.COPILOT_ALLOW_ALL;
  process.env.COPILOT_CLI_PATH = mockCliPath;
  process.env.COPILOT_ENABLED = 'true';
  process.env.COPILOT_ALLOW_ALL = 'false';

  const store = new DataStore(tmpDir, 'copilot:gpt-5');
  await store.init();
  await store.updateSettings({ approvalMode: 'ask', activeModel: 'copilot:gpt-5' });
  const mcpManager = new McpManager();
  const approvalManager = new ApprovalManager(5_000);
  const orchestrator = new AgentOrchestrator(store, mcpManager, approvalManager);

  try {
    const conv = await store.createConversation('Copilot Test');
    const events: ChatStreamEvent[] = [];
    let activeRunId = '';

    await orchestrator.runChatTurn({
      conversationId: conv.id,
      userMessage: 'workspace dışındaki dosyayı oku',
      emit: (evt) => {
        events.push(evt);
        if (evt.type === 'run_started') {
          activeRunId = evt.runId;
        }
        if (evt.type === 'tool_approval_required') {
          setImmediate(() => {
            approvalManager.resolveApproval(activeRunId, evt.approvalId, {
              approved: true,
              switchToAuto: true,
            });
          });
        }
      },
    });

    assert.equal(
      events.some((e) => e.type === 'tool_approval_required'),
      true,
      'expected Copilot permission denial to trigger UI approval request',
    );
    const doneEvt = events.find(
      (e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done',
    );
    assert.ok(doneEvt, 'expected done event after Copilot permission approval');
    assert.equal(doneEvt.message.content, 'Copilot izinlerle başarıyla tamamladı.');
    assert.equal(store.getSettings().approvalMode, 'auto');

    // Next turn in auto mode should invoke Copilot CLI once with all permission flags
    await orchestrator.runChatTurn({
      conversationId: conv.id,
      userMessage: 'tekrar dene',
      emit: () => {},
    });

    const logLines = (await fs.readFile(invocationLogPath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { args: string[]; stdin: string });

    assert.equal(logLines.length, 3);
    for (const entry of logLines) {
      assert.equal(entry.args.includes('-p'), false);
      assert.equal(entry.args.includes('--prompt'), false);
    }
    assert.match(logLines[0].stdin, /workspace dışındaki dosyayı oku/);
    assert.match(logLines[1].stdin, /workspace dışındaki dosyayı oku/);
    assert.match(logLines[2].stdin, /tekrar dene/);
    assert.equal(logLines[0].args.includes('--allow-all-tools'), false);
    assert.ok(logLines[1].args.includes('--allow-all-tools'));
    assert.ok(logLines[1].args.includes('--allow-all-paths'));
    assert.ok(logLines[1].args.includes('--allow-all-urls'));
    assert.ok(logLines[2].args.includes('--allow-all-tools'));
    assert.ok(logLines[2].args.includes('--allow-all-paths'));
    assert.ok(logLines[2].args.includes('--allow-all-urls'));
  } finally {
    if (prevCliPath === undefined) delete process.env.COPILOT_CLI_PATH;
    else process.env.COPILOT_CLI_PATH = prevCliPath;
    if (prevEnabled === undefined) delete process.env.COPILOT_ENABLED;
    else process.env.COPILOT_ENABLED = prevEnabled;
    if (prevAllowAll === undefined) delete process.env.COPILOT_ALLOW_ALL;
    else process.env.COPILOT_ALLOW_ALL = prevAllowAll;

    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Copilot CLI delivers large prompts (200KB+) via stdin without exceeding argv limits and handles early exit EPIPE safely', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-copilot-large-'));
  const echoCliPath = path.join(tmpDir, 'mock-copilot-echo.mjs');
  const failEarlyCliPath = path.join(tmpDir, 'mock-copilot-fail-early.mjs');

  const echoScript = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('-p') || args.includes('--prompt')) {
  console.error('unexpected -p/--prompt flag in argv');
  process.exit(2);
}
if (args.join(' ').length >= 1024) {
  console.error('argv too long: ' + args.join(' ').length);
  process.exit(3);
}
const stdinText = fs.readFileSync(0, 'utf8');
const hasSentinel = stdinText.includes('SENTINEL_END_MARKER_42');
console.log(JSON.stringify({
  type: 'assistant.message_delta',
  data: { deltaContent: 'len=' + stdinText.length + ';sentinel=' + hasSentinel }
}));
`;

  const failEarlyScript = `#!/usr/bin/env node
process.stderr.write('Erken çıkış test hatası\\n');
process.exit(1);
`;

  await fs.writeFile(echoCliPath, echoScript, 'utf8');
  await fs.chmod(echoCliPath, 0o755);
  await fs.writeFile(failEarlyCliPath, failEarlyScript, 'utf8');
  await fs.chmod(failEarlyCliPath, 0o755);

  const prevCliPath = process.env.COPILOT_CLI_PATH;
  const prevEnabled = process.env.COPILOT_ENABLED;
  const prevAllowAll = process.env.COPILOT_ALLOW_ALL;
  process.env.COPILOT_ENABLED = 'true';
  process.env.COPILOT_ALLOW_ALL = 'false';

  const largeSystemPrompt = 'A'.repeat(120_000);
  const largeUserMessage = `${'B'.repeat(90_000)} SENTINEL_END_MARKER_42`;

  try {
    process.env.COPILOT_CLI_PATH = echoCliPath;
    const res = await runCopilotCliTurn({
      model: 'gpt-5',
      systemPrompt: largeSystemPrompt,
      history: [{ role: 'user', content: largeUserMessage }],
      mcpDefinitions: [],
      allowAll: true,
      emit: () => {},
    });
    const match = /^len=(\d+);sentinel=(true|false)$/.exec(res.content);
    assert.ok(match, `unexpected mock output: ${res.content}`);
    assert.ok(Number(match[1]) > 210_000, `expected >210000 chars over stdin, got ${match[1]}`);
    assert.equal(match[2], 'true');

    process.env.COPILOT_CLI_PATH = failEarlyCliPath;
    await assert.rejects(
      () =>
        runCopilotCliTurn({
          model: 'gpt-5',
          systemPrompt: largeSystemPrompt,
          history: [{ role: 'user', content: largeUserMessage }],
          mcpDefinitions: [],
          allowAll: true,
          emit: () => {},
        }),
      /Erken çıkış test hatası/,
    );
  } finally {
    if (prevCliPath === undefined) delete process.env.COPILOT_CLI_PATH;
    else process.env.COPILOT_CLI_PATH = prevCliPath;
    if (prevEnabled === undefined) delete process.env.COPILOT_ENABLED;
    else process.env.COPILOT_ENABLED = prevEnabled;
    if (prevAllowAll === undefined) delete process.env.COPILOT_ALLOW_ALL;
    else process.env.COPILOT_ALLOW_ALL = prevAllowAll;

    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/chat handles parallel streams across two conversations without mixing messages', async () => {
  const mockLiteLLM = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      for await (const chunk of req) {
        body += Buffer.from(chunk).toString('utf8');
      }
      const isAlpha = body.includes('SORU_ALPHA');
      const replyFirst = isAlpha ? 'ALPHA_1 ' : 'BETA_1 ';
      const replySecond = isAlpha ? 'ALPHA_2' : 'BETA_2';

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: replyFirst } }] })}\n\n`);
      setTimeout(() => {
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: replySecond }, finish_reason: 'stop' }] })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      }, isAlpha ? 80 : 20);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => mockLiteLLM.listen(0, '127.0.0.1', resolve));
  const llmAddr = mockLiteLLM.address();
  const llmPort = typeof llmAddr === 'object' && llmAddr ? llmAddr.port : 0;

  const prevBase = process.env.LITELLM_BASE_URL;
  const prevKey = process.env.LITELLM_API_KEY;
  process.env.LITELLM_BASE_URL = `http://127.0.0.1:${llmPort}`;
  process.env.LITELLM_API_KEY = 'sk-test';

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-parallel-chat-'));
  const store = new DataStore(tmpDir, 'test-model');
  await store.init();
  const mcpManager = new McpManager();
  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const convA = await store.createConversation('Paralel A');
    const convB = await store.createConversation('Paralel B');

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convA.id, message: 'SORU_ALPHA' }),
      }),
      fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convB.id, message: 'SORU_BETA' }),
      }),
    ]);

    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);

    const parseSseText = async (res: Response) => {
      const raw = await res.text();
      return raw
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => JSON.parse(l.slice(5).trim()) as { type: string; conversationId?: string; message?: { content: string } });
    };

    const [eventsA, eventsB] = await Promise.all([parseSseText(resA), parseSseText(resB)]);
    const startedA = eventsA.find((e) => e.type === 'run_started');
    const startedB = eventsB.find((e) => e.type === 'run_started');
    assert.equal(startedA?.conversationId, convA.id);
    assert.equal(startedB?.conversationId, convB.id);

    const doneA = eventsA.find((e) => e.type === 'done');
    const doneB = eventsB.find((e) => e.type === 'done');
    assert.equal(doneA?.message?.content, 'ALPHA_1 ALPHA_2');
    assert.equal(doneB?.message?.content, 'BETA_1 BETA_2');

    const persistedA = store.getConversation(convA.id);
    const persistedB = store.getConversation(convB.id);
    assert.deepEqual(
      persistedA?.messages.map((m) => m.content),
      ['SORU_ALPHA', 'ALPHA_1 ALPHA_2'],
    );
    assert.deepEqual(
      persistedB?.messages.map((m) => m.content),
      ['SORU_BETA', 'BETA_1 BETA_2'],
    );
  } finally {
    if (prevBase === undefined) delete process.env.LITELLM_BASE_URL;
    else process.env.LITELLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LITELLM_API_KEY;
    else process.env.LITELLM_API_KEY = prevKey;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockLiteLLM.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Prompt templates CRUD persists in DataStore and works via /api/templates', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-tpl-'));
  const store = new DataStore(tmpDir, 'gpt-4o');
  await store.init();

  const mcpManager = new McpManager([], store);
  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    const initialRes = await fetch(`${baseUrl}/api/templates`);
    assert.equal(initialRes.status, 200);
    const initialJson = (await initialRes.json()) as {
      templates: Array<{ id: string; title: string; prompt: string }>;
    };
    assert.ok(initialJson.templates.length >= 1);

    const createRes = await fetch(`${baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'UA2 Ticketlarını Getir',
        category: 'Jira',
        prompt: 'UA2 takımı altında açık filtresi ile olan kartları getir',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      template: { id: string; title: string; category: string; prompt: string };
    };
    assert.equal(createdJson.template.title, 'UA2 Ticketlarını Getir');
    assert.equal(createdJson.template.category, 'Jira');

    const updateRes = await fetch(
      `${baseUrl}/api/templates/${encodeURIComponent(createdJson.template.id)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: 'UA2 takımı altında yüksek öncelikli kartları getir',
        }),
      },
    );
    assert.equal(updateRes.status, 200);
    const updatedJson = (await updateRes.json()) as { template: { prompt: string } };
    assert.match(updatedJson.template.prompt, /yüksek öncelikli/);

    // Verify persistence across reload
    const reloaded = new DataStore(tmpDir, 'gpt-4o');
    await reloaded.init();
    const found = reloaded.listTemplates().find((t) => t.id === createdJson.template.id);
    assert.ok(found);
    assert.match(found.prompt, /yüksek öncelikli/);

    const delRes = await fetch(
      `${baseUrl}/api/templates/${encodeURIComponent(createdJson.template.id)}`,
      { method: 'DELETE' },
    );
    assert.equal(delRes.status, 200);
    assert.equal(
      store.listTemplates().some((t) => t.id === createdJson.template.id),
      false,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Per-tool MCP toggles persist, guard runtime execution, filter Copilot config, and update system prompt', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-tool-toggle-'));
  const store = new DataStore(tmpDir, 'gpt-4o');
  await store.init();
  const mcpManager = new McpManager();
  await mcpManager.initAll(store.getDisabledMcpServers(), store.getDisabledMcpTools());

  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  const reloadedManager = new McpManager();
  try {
    // 1. Disable single tool gitlab__get_project via API
    const disableOneRes = await fetch(
      `${baseUrl}/api/mcp/servers/gitlab/tools/get_project/toggle`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(disableOneRes.status, 200);
    const disableOneJson = (await disableOneRes.json()) as {
      server: {
        id: string;
        tools: Array<{ name: string; fullName: string; enabled: boolean }>;
      };
    };
    const totalGitlabTools = disableOneJson.server.tools.length;
    assert.ok(totalGitlabTools > 1, 'expected multiple gitlab tools');
    assert.equal(
      disableOneJson.server.tools.find((t) => t.name === 'get_project')?.enabled,
      false,
    );
    assert.ok(
      disableOneJson.server.tools
        .filter((t) => t.name !== 'get_project')
        .every((t) => t.enabled === true),
    );

    // Runtime index & call guard exclude disabled tool
    assert.equal(mcpManager.getTool('gitlab__get_project'), undefined);
    assert.equal(
      mcpManager.getAllTools().some((t) => t.fullName === 'gitlab__get_project'),
      false,
    );
    const blockedCall = await mcpManager.callTool('gitlab__get_project', {});
    assert.equal(blockedCall.isError, true);
    assert.match(blockedCall.text, /devre dışı/);

    // Partial Copilot allowlist excludes get_project and retains other GitLab tools
    const partialCopilotCfg = buildCopilotMcpConfigJson(
      mcpManager.getCopilotServerDefinitions(),
    );
    assert.ok(partialCopilotCfg.mcpServers.gitlab);
    assert.ok(Array.isArray(partialCopilotCfg.mcpServers.gitlab.tools));
    assert.equal(
      partialCopilotCfg.mcpServers.gitlab.tools.includes('get_project'),
      false,
    );
    assert.equal(
      partialCopilotCfg.mcpServers.gitlab.tools.length,
      totalGitlabTools - 1,
    );

    // System prompt reflects enabled/total count and disabled tool name
    const serversInfo = mcpManager.getServersInfo();
    const gitlabInfo = serversInfo.find((s) => s.id === 'gitlab');
    assert.ok(gitlabInfo);
    const connectedGitlabPrompt = buildSystemPrompt(
      store.getSettings(),
      [],
      [{ ...gitlabInfo, status: 'connected' }],
    );
    assert.match(
      connectedGitlabPrompt,
      new RegExp(`Hazır \\(${totalGitlabTools - 1}/${totalGitlabTools} araç aktif; kapalı: get_project\\)`),
    );

    // Persistence across DataStore reload and fresh McpManager startup
    const reloadedStore = new DataStore(tmpDir, 'gpt-4o');
    await reloadedStore.init();
    assert.ok(reloadedStore.getDisabledMcpTools().includes('gitlab__get_project'));

    await reloadedManager.initAll(
      reloadedStore.getDisabledMcpServers(),
      reloadedStore.getDisabledMcpTools(),
    );
    const reloadedGitlab = reloadedManager.getServersInfo().find((s) => s.id === 'gitlab');
    assert.ok(reloadedGitlab);
    assert.equal(
      reloadedGitlab.tools.find((t) => t.name === 'get_project')?.enabled,
      false,
    );
    assert.equal(reloadedManager.getTool('gitlab__get_project'), undefined);

    // Bulk disable all GitLab tools -> omitted from Copilot MCP config
    const disableAllRes = await fetch(
      `${baseUrl}/api/mcp/servers/gitlab/tools/toggle-all`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(disableAllRes.status, 200);
    const disableAllJson = (await disableAllRes.json()) as {
      server: { tools: Array<{ enabled: boolean }> };
    };
    assert.ok(disableAllJson.server.tools.every((t) => t.enabled === false));
    const omittedCopilotCfg = buildCopilotMcpConfigJson(
      mcpManager.getCopilotServerDefinitions(),
    );
    assert.equal(omittedCopilotCfg.mcpServers.gitlab, undefined);

    // Prompt reports all tools disabled when connected server has 0 active tools
    const allDisabledInfo = mcpManager.getServersInfo().find((s) => s.id === 'gitlab');
    assert.ok(allDisabledInfo);
    const allDisabledPrompt = buildSystemPrompt(
      store.getSettings(),
      [],
      [{ ...allDisabledInfo, status: 'connected' }],
    );
    assert.match(allDisabledPrompt, /Tüm araçları devre dışı \(kullanıcı kapattı\)/);

    // Bulk re-enable all GitLab tools -> restored in Copilot config without restricted tools array
    const enableAllRes = await fetch(
      `${baseUrl}/api/mcp/servers/gitlab/tools/toggle-all`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
    );
    assert.equal(enableAllRes.status, 200);
    assert.ok(mcpManager.getTool('gitlab__get_project'));
    const restoredCopilotCfg = buildCopilotMcpConfigJson(
      mcpManager.getCopilotServerDefinitions(),
    );
    assert.ok(restoredCopilotCfg.mcpServers.gitlab);
    assert.equal(restoredCopilotCfg.mcpServers.gitlab.tools, undefined);

    // Error cases: 404 for unknown server / tool
    const unknownServerRes = await fetch(
      `${baseUrl}/api/mcp/servers/nonexistent/tools/foo/toggle`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(unknownServerRes.status, 404);

    const unknownToolRes = await fetch(
      `${baseUrl}/api/mcp/servers/gitlab/tools/no_such_tool/toggle`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(unknownToolRes.status, 404);

    // Error case: 400 when toggling a tool on a disabled server
    await fetch(`${baseUrl}/api/mcp/servers/desktop/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const disabledServerToolRes = await fetch(
      `${baseUrl}/api/mcp/servers/desktop/tools/type_text/toggle`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(disabledServerToolRes.status, 400);

    // DataStore bulk persistence directly
    await store.setMcpToolsEnabled(['jira__update_issue', 'jira__delete_x'], false);
    assert.ok(store.getDisabledMcpTools().includes('jira__update_issue'));
    await store.setMcpToolEnabled('jira__update_issue', true);
    assert.equal(store.getDisabledMcpTools().includes('jira__update_issue'), false);
    assert.ok(store.getDisabledMcpTools().includes('jira__delete_x'));
  } finally {
    await reloadedManager.closeAll();
    await mcpManager.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('DataStore migrates legacy conversations.json into split per-conversation files and deletes cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-split-store-'));
  try {
    const legacyPayload = {
      conversations: [
        {
          id: 'conv-legacy-1',
          title: 'Eski Sohbet 1',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
          messages: [
            { id: 'm1', role: 'user', content: 'Merhaba', createdAt: '2026-01-02T00:00:00.000Z' },
          ],
        },
        {
          id: 'conv-legacy-2',
          title: 'Eski Sohbet 2',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-03T00:00:00.000Z',
          messages: [],
        },
      ],
    };
    await fs.writeFile(
      path.join(tmpDir, 'conversations.json'),
      JSON.stringify(legacyPayload, null, 2),
      'utf8',
    );

    const store = new DataStore(tmpDir, 'gpt-4o');
    await store.init();

    // Backup legacy file preserved, index + split files created
    const legacyStat = await fs.stat(path.join(tmpDir, 'conversations.json'));
    assert.ok(legacyStat.size > 0);
    const indexRaw = await fs.readFile(path.join(tmpDir, 'conversations-index.json'), 'utf8');
    const indexJson = JSON.parse(indexRaw) as { conversations: Array<{ id: string }> };
    assert.equal(indexJson.conversations.length, 2);
    assert.equal(indexJson.conversations[0].id, 'conv-legacy-2');

    // Append message writes split file and reloads cleanly
    await store.appendMessage('conv-legacy-1', {
      id: 'm2',
      role: 'assistant',
      content: 'Selam!',
      createdAt: '2026-01-04T00:00:00.000Z',
    });

    const reloaded = new DataStore(tmpDir, 'gpt-4o');
    await reloaded.init();
    assert.equal(reloaded.getConversation('conv-legacy-1')?.messages.length, 2);
    assert.equal(reloaded.listConversations()[0].id, 'conv-legacy-1');

    // Deleting removes per-conversation file and updates index
    assert.equal(await reloaded.deleteConversation('conv-legacy-2'), true);
    await assert.rejects(
      fs.stat(path.join(tmpDir, 'conversations', 'conv-legacy-2.json')),
    );
    assert.equal(reloaded.listConversations().length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('selectNotesForContext ignores stop words and enforces count/char budgets while keeping pinned notes', () => {
  const now = new Date().toISOString();
  const notes = [
    {
      id: 'pinned-1',
      title: 'Kritik Kural',
      category: 'general' as const,
      content: 'Her zaman production için dikkatli ol.',
      enabled: true,
      pinned: true,
      updatedAt: now,
    },
    ...Array.from({ length: 18 }, (_, i) => ({
      id: `note-${i}`,
      title: `Servis Notu ${i}`,
      category: 'general' as const,
      content: `Bu bir genel nottur; the and for ile son yeni ${i} `.repeat(30),
      enabled: true,
      updatedAt: new Date(Date.now() - i * 1000).toISOString(),
    })),
    {
      id: 'match-kafka',
      title: 'Kafka Broker Ayarları',
      category: 'services' as const,
      content: 'kafka-prod.internal:9092 üzerinde çalışır',
      enabled: true,
      tags: ['kafka'],
      updatedAt: now,
    },
  ];

  const stopWordOnly = selectNotesForContext(notes, 'bir için son yeni the and for');
  assert.deepEqual(
    stopWordOnly.fullNotes.map((n) => n.id),
    ['pinned-1'],
    'stop words must not pull unrelated notes into fullNotes',
  );
  assert.equal(stopWordOnly.indexOnlyNotes.length, 19);

  const kafkaQuery = selectNotesForContext(notes, 'kafka broker bağlantı hatası');
  assert.ok(kafkaQuery.fullNotes.some((n) => n.id === 'pinned-1'));
  assert.ok(kafkaQuery.fullNotes.some((n) => n.id === 'match-kafka'));
  assert.ok(kafkaQuery.fullNotes.length <= 11);
});

test('buildBoundedHistoryMessages and compactToolMessagesForIteration cap context cleanly', () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({
    id: `m-${i}`,
    role: (i === 29 ? 'user' : i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: i === 29 ? 'En güncel kullanıcı mesajı' : `Mesaj ${i}: ` + 'x'.repeat(6_000),
    createdAt: new Date().toISOString(),
  }));

  const bounded = buildBoundedHistoryMessages(messages, {
    maxMessages: 24,
    maxTotalChars: 48_000,
    maxOlderMessageChars: 4_000,
  });
  assert.ok(bounded.omittedCount > 0);
  assert.ok(bounded.messages.length <= 24);
  const last = bounded.messages[bounded.messages.length - 1];
  assert.equal(last.role, 'user');
  assert.equal(last.content, 'En güncel kullanıcı mesajı');
  assert.ok(
    bounded.messages.some(
      (m) => m.role !== 'tool' && m.content.includes('eski mesaj kısaltıldı'),
    ),
  );

  const longTool = 'L'.repeat(6_000);
  const iterMessages = [
    { role: 'system' as const, content: 'sys' },
    { role: 'tool' as const, tool_call_id: 't1', content: longTool },
    { role: 'tool' as const, tool_call_id: 't2', content: longTool },
    { role: 'tool' as const, tool_call_id: 't3', content: 'recent-3' },
    { role: 'tool' as const, tool_call_id: 't4', content: 'recent-4' },
    { role: 'tool' as const, tool_call_id: 't5', content: longTool },
    { role: 'tool' as const, tool_call_id: 't6', content: 'recent-6' },
  ];
  const compacted = compactToolMessagesForIteration(iterMessages, 4, 3_500);
  const t1 = compacted.find((m) => m.role === 'tool' && m.tool_call_id === 't1');
  const t2 = compacted.find((m) => m.role === 'tool' && m.tool_call_id === 't2');
  const t5 = compacted.find((m) => m.role === 'tool' && m.tool_call_id === 't5');
  assert.ok(t1 && t1.role === 'tool' && t1.content.includes('önceki adım araç çıktısı kısaltıldı'));
  assert.ok(t2 && t2.role === 'tool' && t2.content.includes('önceki adım araç çıktısı kısaltıldı'));
  assert.ok(t5 && t5.role === 'tool' && t5.content.length === longTool.length);
  // Original array untouched
  assert.equal(iterMessages[1].role === 'tool' ? iterMessages[1].content.length : 0, 6_000);
});

test('AgentOrchestrator executes contiguous read-only tool calls in parallel and preserves order', async () => {
  let reqCount = 0;
  let capturedToolContents: Array<{ tool_call_id: string; content: string }> = [];

  const mockLiteLLM = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let bodyStr = '';
      for await (const chunk of req) {
        bodyStr += chunk.toString('utf8');
      }
      const parsed = JSON.parse(bodyStr) as {
        messages: Array<{ role: string; tool_call_id?: string; content?: string }>;
      };
      reqCount += 1;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });

      if (reqCount === 1) {
        res.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"jira__get_issue","arguments":"{\\"key\\":\\"A-1\\"}"}},{"index":1,"id":"c2","type":"function","function":{"name":"jira__get_issue","arguments":"{\\"key\\":\\"B-2\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      capturedToolContents = parsed.messages
        .filter((m) => m.role === 'tool')
        .map((m) => ({
          tool_call_id: m.tool_call_id ?? '',
          content: m.content ?? '',
        }));
      res.write(
        'data: {"choices":[{"delta":{"content":"İki kart paralel okundu."},"finish_reason":"stop"}]}\n\n',
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => mockLiteLLM.listen(0, '127.0.0.1', resolve));
  const llmPort = (mockLiteLLM.address() as { port: number }).port;

  const prevBase = process.env.LITELLM_BASE_URL;
  const prevKey = process.env.LITELLM_API_KEY;
  process.env.LITELLM_BASE_URL = `http://127.0.0.1:${llmPort}`;
  process.env.LITELLM_API_KEY = 'sk-test';

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-parallel-tools-'));
  const store = new DataStore(tmpDir, 'test-model');
  await store.init();

  const fakeMcp = {
    getToolVersion: () => 1,
    getServersInfo: () => [
      {
        id: 'jira',
        label: 'Jira',
        description: '',
        enabled: true,
        copilotAllowed: true,
        availableForActiveProvider: true,
        status: 'connected' as const,
        requiredEnvVars: [],
        missingEnvVars: [],
        tools: [],
      },
    ],
    getAllTools: () => [
      {
        fullName: 'jira__get_issue',
        serverId: 'jira',
        serverLabel: 'Jira',
        toolName: 'get_issue',
        description: 'Read issue',
        risk: 'read' as const,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    getTool: (name: string) =>
      name === 'jira__get_issue'
        ? {
            fullName: 'jira__get_issue',
            serverId: 'jira',
            serverLabel: 'Jira',
            toolName: 'get_issue',
            description: 'Read issue',
            risk: 'read' as const,
            inputSchema: { type: 'object', properties: {} },
          }
        : undefined,
    isToolDisabled: () => false,
    callTool: async (_fullName: string, args: Record<string, unknown>) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return { text: `issue:${String(args.key)}`, isError: false };
    },
  } as unknown as McpManager;

  const orchestrator = new AgentOrchestrator(store, fakeMcp, new ApprovalManager());
  const events: ChatStreamEvent[] = [];

  try {
    const conv = await store.createConversation();
    const startMs = Date.now();
    await orchestrator.runChatTurn({
      conversationId: conv.id,
      userMessage: 'A-1 ve B-2 kartlarını oku',
      emit: (evt) => events.push(evt),
    });
    const elapsedMs = Date.now() - startMs;

    assert.ok(elapsedMs < 230, `expected parallel execution (<230ms), got ${elapsedMs}ms`);
    assert.deepEqual(capturedToolContents, [
      { tool_call_id: 'c1', content: 'issue:A-1' },
      { tool_call_id: 'c2', content: 'issue:B-2' },
    ]);
    const doneEvt = events.find((e) => e.type === 'done');
    assert.ok(doneEvt && doneEvt.type === 'done');
    assert.equal(doneEvt.message.content, 'İki kart paralel okundu.');
    assert.deepEqual(
      doneEvt.message.toolCalls?.map((tc) => tc.id),
      ['c1', 'c2'],
    );
  } finally {
    if (prevBase === undefined) delete process.env.LITELLM_BASE_URL;
    else process.env.LITELLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LITELLM_API_KEY;
    else process.env.LITELLM_API_KEY = prevKey;

    await new Promise<void>((resolve) => mockLiteLLM.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('GET /api/mcp/servers compresses responses >= 2KB with gzip when accepted', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-gzip-'));
  const store = new DataStore(tmpDir, 'gpt-4o');
  await store.init();
  const mcpManager = new McpManager();
  await mcpManager.initAll();

  const app = createApp({ dataStore: store, mcpManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const result = await new Promise<{ encoding?: string; body: Buffer }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/mcp/servers',
          method: 'GET',
          headers: { 'Accept-Encoding': 'gzip' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              encoding: res.headers['content-encoding'],
              body: Buffer.concat(chunks),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });

    assert.equal(result.encoding, 'gzip');
    const decoded = JSON.parse(zlib.gunzipSync(result.body).toString('utf8')) as {
      servers: Array<{ id: string }>;
    };
    assert.ok(decoded.servers.length >= 10);
  } finally {
    await mcpManager.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('detectCopilotCli caches default calls and bypasses cache for explicit overrides', () => {
  clearCopilotCliCache();
  const prevCustom = process.env.COPILOT_CLI_PATH;
  try {
    process.env.COPILOT_CLI_PATH = '/opt/cached/copilot';
    assert.equal(detectCopilotCli(), '/opt/cached/copilot');

    // Explicit override always bypasses cache
    assert.equal(
      detectCopilotCli({ COPILOT_CLI_PATH: '/opt/override/copilot' }),
      '/opt/override/copilot',
    );
    clearCopilotCliCache();
  } finally {
    if (prevCustom === undefined) delete process.env.COPILOT_CLI_PATH;
    else process.env.COPILOT_CLI_PATH = prevCustom;
    clearCopilotCliCache();
  }
});

test('EncryptedFileCredentialBackend encrypts secrets at rest and supports round-trip updates and deletes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-vault-'));
  try {
    const backend = new EncryptedFileCredentialBackend(tmpDir);
    await backend.setMany({
      JIRA_API_TOKEN: 'secret-jira-pat-123',
      JIRA_PASSWORD: 'SuperSecretPassword!',
    });

    const vaultPath = path.join(tmpDir, '.credentials.enc');
    const rawContent = await fs.readFile(vaultPath, 'utf8');
    assert.equal(rawContent.includes('secret-jira-pat-123'), false);
    assert.equal(rawContent.includes('SuperSecretPassword!'), false);

    const loaded = await backend.loadAll(['JIRA_API_TOKEN', 'JIRA_PASSWORD', 'GITLAB_TOKEN']);
    assert.deepEqual(loaded, {
      JIRA_API_TOKEN: 'secret-jira-pat-123',
      JIRA_PASSWORD: 'SuperSecretPassword!',
    });

    await backend.setMany({ JIRA_PASSWORD: 'RotatedPassword#2' });
    await backend.deleteMany(['JIRA_API_TOKEN']);
    const afterUpdate = await backend.loadAll(['JIRA_API_TOKEN', 'JIRA_PASSWORD']);
    assert.deepEqual(afterUpdate, {
      JIRA_PASSWORD: 'RotatedPassword#2',
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WindowsCredentialManagerBackend sends JSON via stdin using PowerShell 5.1-safe advapi32 script and enforces 2560-byte cap', async () => {
  const script = buildWindowsCredentialScript();
  assert.match(script, /advapi32\.dll/);
  assert.match(script, /CredWriteW/);
  assert.match(script, /CredReadW/);
  assert.match(script, /CredDeleteW/);
  assert.match(script, /OpenStandardInput/);
  assert.match(script, /OpenStandardOutput/);
  assert.equal(script.includes('-AsHashtable'), false);

  const calls: Array<{ command: string; args: string[]; stdinText: string }> = [];
  const backend = new WindowsCredentialManagerBackend(async (command, args, stdinText) => {
    calls.push({ command, args, stdinText });
    const req = JSON.parse(stdinText) as { op: string };
    if (req.op === 'getMany') {
      return {
        code: 0,
        stdout: JSON.stringify({ JIRA_PASSWORD: 'WinVaultPassword!' }),
        stderr: '',
      };
    }
    return { code: 0, stdout: JSON.stringify({ ok: true, count: 1 }), stderr: '' };
  });

  await backend.setMany({ JIRA_PASSWORD: 'WinVaultPassword!' });
  const loaded = await backend.loadAll(['JIRA_PASSWORD']);
  await backend.deleteMany(['JIRA_PASSWORD']);

  assert.deepEqual(loaded, { JIRA_PASSWORD: 'WinVaultPassword!' });
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.command, 'powershell.exe');
    assert.equal(call.args.includes('-Command'), false);
    const encIdx = call.args.indexOf('-EncodedCommand');
    assert.ok(encIdx >= 0 && call.args[encIdx + 1], 'expected -EncodedCommand argument');
    const decoded = Buffer.from(call.args[encIdx + 1], 'base64').toString('utf16le');
    assert.equal(decoded, script);
    assert.equal(
      call.args.some((a) => a.includes('WinVaultPassword!')),
      false,
      'secret must never be passed via CLI args',
    );
  }
  assert.deepEqual(JSON.parse(calls[0].stdinText), {
    op: 'setMany',
    entries: { JIRA_PASSWORD: 'WinVaultPassword!' },
  });
  assert.deepEqual(JSON.parse(calls[1].stdinText), {
    op: 'getMany',
    keys: ['JIRA_PASSWORD'],
  });
  assert.deepEqual(JSON.parse(calls[2].stdinText), {
    op: 'deleteMany',
    keys: ['JIRA_PASSWORD'],
  });

  const oversized = 'x'.repeat(1281); // 2562 bytes in UTF-16LE
  await assert.rejects(() => backend.setMany({ JIRA_PASSWORD: oversized }), /2560 byte/);
});

test('CredentialManager hydrates vault over .env, scrubs secrets while preserving URLs/comments, and masks overview output', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-cred-mgr-'));
  const dataDir = path.join(tmpDir, 'data');
  const envFilePath = path.join(tmpDir, '.env');
  const targetEnv: NodeJS.ProcessEnv = {
    JIRA_BASE_URL: 'https://jira.internal.local',
    GITLAB_BASE_URL: 'https://gitlab.internal.local',
    LITELLM_API_KEY: 'env-litellm-key',
    JIRA_API_TOKEN: 'env-jira-token',
    GITLAB_TOKEN: 'env-gitlab-token',
    JIRA_USERNAME: 'env-user',
  };

  try {
    await fs.writeFile(
      envFilePath,
      [
        '# Şirket URL ayarları',
        'JIRA_BASE_URL=https://jira.internal.local',
        'GITLAB_BASE_URL=https://gitlab.internal.local',
        '# Kullanıcı kimlik bilgileri',
        'LITELLM_API_KEY=env-litellm-key',
        'JIRA_API_TOKEN="env-jira-token"',
        'GITLAB_TOKEN=env-gitlab-token',
        'JIRA_USERNAME=env-user',
        '',
      ].join('\n'),
      'utf8',
    );

    const mgr = new CredentialManager({ dataDir, envFilePath, targetEnv });
    await mgr.init();

    // Store overrides .env precedence
    await mgr.setCredentials({ JIRA_API_TOKEN: 'vault-jira-override' });
    assert.equal(targetEnv.JIRA_API_TOKEN, 'vault-jira-override');

    // Import remaining .env secrets without overwriting existing vault values, while scrubbing all .env plaintext
    const imported = await mgr.importFromEnvFile({ scrubEnvFile: true });
    assert.ok(imported.importedKeys.includes('LITELLM_API_KEY'));
    assert.ok(imported.importedKeys.includes('GITLAB_TOKEN'));
    assert.equal(imported.importedKeys.includes('JIRA_API_TOKEN'), false);
    assert.ok(imported.scrubbedKeys.includes('LITELLM_API_KEY'));
    assert.ok(imported.scrubbedKeys.includes('JIRA_API_TOKEN'));
    assert.ok(imported.scrubbedKeys.includes('GITLAB_TOKEN'));

    const scrubbedEnv = await fs.readFile(envFilePath, 'utf8');
    assert.match(scrubbedEnv, /# Şirket URL ayarları/);
    assert.match(scrubbedEnv, /JIRA_BASE_URL=https:\/\/jira\.internal\.local/);
    assert.match(scrubbedEnv, /GITLAB_BASE_URL=https:\/\/gitlab\.internal\.local/);
    assert.match(scrubbedEnv, /^LITELLM_API_KEY=$/m);
    assert.match(scrubbedEnv, /^JIRA_API_TOKEN=$/m);
    assert.match(scrubbedEnv, /^GITLAB_TOKEN=$/m);
    assert.equal(scrubbedEnv.includes('env-litellm-key'), false);
    assert.equal(scrubbedEnv.includes('env-jira-token'), false);
    assert.equal(scrubbedEnv.includes('env-gitlab-token'), false);

    // Fresh manager reload auto-hydrates all saved values without reading .env secrets
    const reloadedEnv: NodeJS.ProcessEnv = {
      JIRA_BASE_URL: 'https://jira.internal.local',
      GITLAB_BASE_URL: 'https://gitlab.internal.local',
    };
    const reloaded = new CredentialManager({ dataDir, envFilePath, targetEnv: reloadedEnv });
    await reloaded.init();
    assert.equal(reloadedEnv.LITELLM_API_KEY, 'env-litellm-key');
    assert.equal(reloadedEnv.JIRA_API_TOKEN, 'vault-jira-override');
    assert.equal(reloadedEnv.GITLAB_TOKEN, 'env-gitlab-token');
    assert.equal(reloadedEnv.JIRA_USERNAME, 'env-user');

    // Password update overwrites vault and targetEnv
    await reloaded.setCredentials({ JIRA_PASSWORD: 'UpdatedPassword99!' });
    assert.equal(reloadedEnv.JIRA_PASSWORD, 'UpdatedPassword99!');

    const overview = reloaded.getOverview();
    const jiraGroup = overview.groups.find((g) => g.id === 'jira');
    assert.ok(jiraGroup);
    const passField = jiraGroup.fields.find((f) => f.key === 'JIRA_PASSWORD');
    const userField = jiraGroup.fields.find((f) => f.key === 'JIRA_USERNAME');
    assert.ok(passField && userField);
    assert.equal(passField.source, 'credential_store');
    assert.equal(passField.maskedPreview, '••••••••');
    assert.equal(passField.displayValue, undefined);
    assert.equal(JSON.stringify(overview).includes('UpdatedPassword99!'), false);
    assert.equal(userField.source, 'credential_store');
    assert.equal(userField.displayValue, 'env-user');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Credentials HTTP API updates vault, reconnects affected MCP server, and rejects unknown keys', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-cred-api-'));
  const dataDir = path.join(tmpDir, 'data');
  const envFilePath = path.join(tmpDir, '.env');
  const prevGitlabBase = process.env.GITLAB_BASE_URL;
  const prevGitlabToken = process.env.GITLAB_TOKEN;

  const store = new DataStore(dataDir, 'gpt-4o');
  await store.init();
  const credentialManager = new CredentialManager({ dataDir, envFilePath, targetEnv: process.env });
  await credentialManager.init();
  const mcpManager = new McpManager();

  process.env.GITLAB_BASE_URL = 'https://gitlab.example.local';
  delete process.env.GITLAB_TOKEN;

  const app = createApp({ dataStore: store, mcpManager, credentialManager });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    await mcpManager.initAll();
    const initialGitlab = mcpManager.getServersInfo().find((s) => s.id === 'gitlab');
    assert.equal(initialGitlab?.status, 'unconfigured');

    // GET /api/credentials
    const getRes = await fetch(`${baseUrl}/api/credentials`);
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as { storedCount: number; groups: unknown[] };
    assert.equal(getJson.storedCount, 0);
    assert.equal(getJson.groups.length, 8);

    // PUT unknown key -> 400
    const badRes = await fetch(`${baseUrl}/api/credentials`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: { UNKNOWN_SECRET_KEY: 'abc' } }),
    });
    assert.equal(badRes.status, 400);

    // PUT GITLAB_TOKEN -> saves to vault and reconnects gitlab from unconfigured -> connected
    const saveRes = await fetch(`${baseUrl}/api/credentials`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: { GITLAB_TOKEN: 'glpat-test-token-123' } }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = (await saveRes.json()) as {
      savedKeys: string[];
      reconnectedServers: string[];
      overview: { storedCount: number };
    };
    assert.deepEqual(saveJson.savedKeys, ['GITLAB_TOKEN']);
    assert.ok(saveJson.reconnectedServers.includes('gitlab'));
    assert.equal(saveJson.overview.storedCount, 1);
    assert.equal(JSON.stringify(saveJson).includes('glpat-test-token-123'), false);

    const connectedGitlab = mcpManager.getServersInfo().find((s) => s.id === 'gitlab');
    assert.equal(connectedGitlab?.status, 'connected');

    // POST /api/credentials/import-env with empty .env succeeds cleanly
    await fs.writeFile(
      envFilePath,
      'GITLAB_BASE_URL=https://gitlab.example.local\nJIRA_USERNAME=berat.import\n',
      'utf8',
    );
    const importRes = await fetch(`${baseUrl}/api/credentials/import-env`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scrubEnvFile: true }),
    });
    assert.equal(importRes.status, 200);
    const importJson = (await importRes.json()) as { importedKeys: string[]; scrubbedKeys: string[] };
    assert.deepEqual(importJson.importedKeys, ['JIRA_USERNAME']);
    assert.deepEqual(importJson.scrubbedKeys, ['JIRA_USERNAME']);

    // DELETE /api/credentials/GITLAB_TOKEN removes token and returns gitlab to unconfigured
    const delRes = await fetch(`${baseUrl}/api/credentials/GITLAB_TOKEN`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { deleted: boolean; reconnectedServers: string[] };
    assert.equal(delJson.deleted, true);
    assert.ok(delJson.reconnectedServers.includes('gitlab'));
    assert.equal(process.env.GITLAB_TOKEN, undefined);
    const unconfiguredAgain = mcpManager.getServersInfo().find((s) => s.id === 'gitlab');
    assert.equal(unconfiguredAgain?.status, 'unconfigured');
  } finally {
    await mcpManager.closeAll();
    if (prevGitlabBase === undefined) delete process.env.GITLAB_BASE_URL;
    else process.env.GITLAB_BASE_URL = prevGitlabBase;
    if (prevGitlabToken === undefined) delete process.env.GITLAB_TOKEN;
    else process.env.GITLAB_TOKEN = prevGitlabToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildIsolatedMcpEnv and getCopilotServerDefinitions isolate credentials per MCP server', async () => {
  const sampleEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    LITELLM_API_KEY: 'litellm-secret',
    JIRA_PASSWORD: 'jira-password',
    GITLAB_TOKEN: 'gitlab-secret',
    GITLAB_BASE_URL: 'https://gitlab.internal.local',
  };

  const terminalEnv = buildIsolatedMcpEnv('terminal', sampleEnv);
  assert.equal(terminalEnv.PATH, '/usr/bin');
  assert.equal(terminalEnv.LITELLM_API_KEY, undefined);
  assert.equal(terminalEnv.JIRA_PASSWORD, undefined);
  assert.equal(terminalEnv.GITLAB_TOKEN, undefined);

  const gitlabEnv = buildIsolatedMcpEnv('gitlab', sampleEnv);
  assert.equal(gitlabEnv.GITLAB_TOKEN, 'gitlab-secret');
  assert.equal(gitlabEnv.GITLAB_BASE_URL, 'https://gitlab.internal.local');
  assert.equal(gitlabEnv.JIRA_PASSWORD, undefined);
  assert.equal(gitlabEnv.LITELLM_API_KEY, undefined);

  const prevGitlabToken = process.env.GITLAB_TOKEN;
  const prevJiraPass = process.env.JIRA_PASSWORD;
  const mcpManager = new McpManager();
  try {
    process.env.GITLAB_TOKEN = 'copilot-gitlab-token';
    process.env.JIRA_PASSWORD = 'copilot-jira-password';
    await mcpManager.initAll();
    const defs = mcpManager.getCopilotServerDefinitions(new Set(['gitlab', 'terminal']));
    const gitlabDef = defs.find((d) => d.id === 'gitlab');
    const terminalDef = defs.find((d) => d.id === 'terminal');
    assert.ok(gitlabDef);
    assert.equal(gitlabDef.env?.GITLAB_TOKEN, 'copilot-gitlab-token');
    assert.equal(gitlabDef.env?.JIRA_PASSWORD, undefined);
    assert.ok(terminalDef);
    assert.equal(terminalDef.env, undefined);
  } finally {
    await mcpManager.closeAll();
    if (prevGitlabToken === undefined) delete process.env.GITLAB_TOKEN;
    else process.env.GITLAB_TOKEN = prevGitlabToken;
    if (prevJiraPass === undefined) delete process.env.JIRA_PASSWORD;
    else process.env.JIRA_PASSWORD = prevJiraPass;
  }
});

test('DataStore.truncateMessagesFrom truncates by id, falls back to user index, and resets title at index 0', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-truncate-'));
  try {
    const store = new DataStore(tmpDir, 'gpt-4o');
    await store.init();
    const conv = await store.createConversation();
    const now = new Date().toISOString();

    await store.appendMessage(
      conv.id,
      { id: 'u1', role: 'user', content: 'Birinci soru', createdAt: now },
      'Birinci soru',
    );
    await store.appendMessage(conv.id, {
      id: 'a1',
      role: 'assistant',
      content: 'Birinci cevap',
      createdAt: now,
    });
    await store.appendMessage(conv.id, {
      id: 'u2',
      role: 'user',
      content: 'İkinci soru',
      createdAt: now,
    });
    await store.appendMessage(conv.id, {
      id: 'a2',
      role: 'assistant',
      content: 'İkinci cevap',
      createdAt: now,
    });

    // Refuses to truncate at an assistant message index
    const assistantRes = await store.truncateMessagesFrom(conv.id, {
      messageId: 'a1',
      messageIndex: 1,
    });
    assert.equal(assistantRes?.truncated, false);
    assert.equal(store.getConversation(conv.id)?.messages.length, 4);

    // Falls back to user messageIndex when optimistic local-... ID does not match stored UUID
    const fallbackRes = await store.truncateMessagesFrom(conv.id, {
      messageId: 'local-12345',
      messageIndex: 2,
    });
    assert.equal(fallbackRes?.truncated, true);
    assert.deepEqual(
      store.getConversation(conv.id)?.messages.map((m) => m.id),
      ['u1', 'a1'],
    );
    assert.equal(store.getConversation(conv.id)?.title, 'Birinci soru');

    // Truncates by exact messageId at index 0 and resets title
    const rootRes = await store.truncateMessagesFrom(conv.id, {
      messageId: 'u1',
      messageIndex: 0,
    });
    assert.equal(rootRes?.truncated, true);
    assert.equal(store.getConversation(conv.id)?.messages.length, 0);
    assert.equal(store.getConversation(conv.id)?.title, 'Yeni Sohbet');

    // Reloading confirms persistence
    const reloaded = new DataStore(tmpDir, 'gpt-4o');
    await reloaded.init();
    assert.equal(reloaded.getConversation(conv.id)?.messages.length, 0);
    assert.equal(reloaded.getConversation(conv.id)?.title, 'Yeni Sohbet');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('parseLiteLLMStream separates reasoning_content and chunk-fragmented <think> tags from content', async () => {
  // 1) reasoning_content + content
  const reasoningChunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"Adım 1: kontrol et. "}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning":"Adım 2: özetle."}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Asıl cevap burada."},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const seenText: string[] = [];
  const seenThinking: string[] = [];
  const res1 = await parseLiteLLMStream(
    streamFromChunks(reasoningChunks),
    (d) => seenText.push(d),
    (d) => seenThinking.push(d),
  );
  assert.equal(res1.thinking, 'Adım 1: kontrol et. Adım 2: özetle.');
  assert.equal(res1.content, 'Asıl cevap burada.');
  assert.equal(seenThinking.join(''), 'Adım 1: kontrol et. Adım 2: özetle.');
  assert.equal(seenText.join(''), 'Asıl cevap burada.');

  // 2) Fragmented <think>...</think> across SSE chunks + stray '<' preserved
  const tagChunks = [
    'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"nk>İç düşünce"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" metni</thi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"nk>\\n\\nNihai yanıt (a < b)."}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const tagText: string[] = [];
  const tagThinking: string[] = [];
  const res2 = await parseLiteLLMStream(
    streamFromChunks(tagChunks),
    (d) => tagText.push(d),
    (d) => tagThinking.push(d),
  );
  assert.equal(res2.thinking, 'İç düşünce metni');
  assert.equal(res2.content, 'Nihai yanıt (a < b).');
  assert.equal(tagThinking.join(''), 'İç düşünce metni');
  assert.equal(tagText.join(''), 'Nihai yanıt (a < b).');

  // 3) Reasoning-only response falls back to content when there are no tool calls
  const onlyReasoning = [
    'data: {"choices":[{"delta":{"reasoning_content":"Tek başına çıktı"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fbText: string[] = [];
  const res3 = await parseLiteLLMStream(streamFromChunks(onlyReasoning), (d) => fbText.push(d));
  assert.equal(res3.content, 'Tek başına çıktı');
  assert.equal(res3.thinking, '');
  assert.equal(fbText.join(''), 'Tek başına çıktı');
});

test('AgentOrchestrator runs parallel read-only subagents with subagentModel in orchestrator mode and hides delegate tool in single mode', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'by-assistant-orch-mode-'));
  const observedRequests: Array<{ model: string; hasDelegate: boolean; tools: string[] }> = [];

  const mockServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      model: string;
      messages: Array<{ role: string; content?: string | null; tool_calls?: unknown[] }>;
      tools?: Array<{ function: { name: string } }>;
    };
    const toolNames = (body.tools ?? []).map((t) => t.function.name);
    observedRequests.push({
      model: body.model,
      hasDelegate: toolNames.includes('assistant__delegate_task'),
      tools: toolNames,
    });

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (body.model === 'upper-model') {
      const hasToolResp = body.messages.some((m) => m.role === 'tool');
      if (!hasToolResp && toolNames.includes('assistant__delegate_task')) {
        const chunk = {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'sub_call_1',
                    function: {
                      name: 'assistant__delegate_task',
                      arguments: JSON.stringify({ role: 'Not Ajanı A', task: 'Alpha notunu bul' }),
                    },
                  },
                  {
                    index: 1,
                    id: 'sub_call_2',
                    function: {
                      name: 'assistant__delegate_task',
                      arguments: JSON.stringify({ role: 'Not Ajanı B', task: 'Beta notunu bul' }),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        };
        res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
        return;
      }
      const finalChunk = {
        choices: [{ delta: { content: 'Sentez tamamlandı.' }, finish_reason: 'stop' }],
      };
      res.end(`data: ${JSON.stringify(finalChunk)}\n\ndata: [DONE]\n\n`);
      return;
    }

    // Subagent on lower-model
    const hasSubToolResp = body.messages.some((m) => m.role === 'tool');
    if (!hasSubToolResp) {
      const subCall = {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'read_1',
                  function: {
                    name: 'assistant__search_notes',
                    arguments: JSON.stringify({ query: 'Alpha' }),
                  },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      };
      res.end(`data: ${JSON.stringify(subCall)}\n\ndata: [DONE]\n\n`);
      return;
    }
    const subDone = {
      choices: [{ delta: { content: 'Alt ajan özeti hazır.' }, finish_reason: 'stop' }],
    };
    res.end(`data: ${JSON.stringify(subDone)}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = (mockServer.address() as { port: number }).port;
  const prevBase = process.env.LITELLM_BASE_URL;
  const prevKey = process.env.LITELLM_API_KEY;
  process.env.LITELLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.LITELLM_API_KEY = 'test-key';

  try {
    const store = new DataStore(tmpDir, 'upper-model');
    await store.init();
    const mcpManager = new McpManager();
    const approvalManager = new ApprovalManager();
    const orchestrator = new AgentOrchestrator(store, mcpManager, approvalManager);

    const conv = await store.createConversation('Orch Test');

    // 1) Single mode: delegate tool must NOT be exposed
    await orchestrator.runChatTurn({
      conversationId: conv.id,
      userMessage: 'Merhaba',
      model: 'upper-model',
      emit: () => {},
    });
    assert.equal(observedRequests[0]?.hasDelegate, false);

    // 2) Orchestrator mode: upper-model delegates to two lower-model subagents
    observedRequests.length = 0;
    const saved = await store.updateSettings({
      agentMode: 'orchestrator',
      subagentModel: 'lower-model',
    });
    assert.equal(saved.agentMode, 'orchestrator');
    assert.equal(saved.subagentModel, 'lower-model');

    const events: ChatStreamEvent[] = [];
    await orchestrator.runChatTurn({
      conversationId: conv.id,
      userMessage: 'Paralel araştır',
      model: 'upper-model',
      emit: (e) => events.push(e),
    });

    assert.equal(observedRequests[0]?.model, 'upper-model');
    assert.equal(observedRequests[0]?.hasDelegate, true);
    const subReqs = observedRequests.filter((r) => r.model === 'lower-model');
    assert.ok(subReqs.length >= 2);
    assert.equal(
      subReqs.every((r) => !r.hasDelegate && !r.tools.includes('assistant__save_note')),
      true,
    );

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent && doneEvent.type === 'done');
    assert.equal(doneEvent.message.content, 'Sentez tamamlandı.');
    const subTraces = (doneEvent.message.toolCalls ?? []).filter((tc) => tc.serverId === 'subagent');
    const childTraces = (doneEvent.message.toolCalls ?? []).filter((tc) =>
      Boolean(tc.parentToolCallId),
    );
    assert.equal(subTraces.length, 2);
    assert.equal(subTraces[0]?.actorModel, 'lower-model');
    assert.ok(childTraces.length >= 2);
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    if (prevBase === undefined) delete process.env.LITELLM_BASE_URL;
    else process.env.LITELLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.LITELLM_API_KEY;
    else process.env.LITELLM_API_KEY = prevKey;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
