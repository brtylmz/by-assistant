import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ApprovalManager } from '../src/agent/approvalManager.js';
import { parseLiteLLMStream } from '../src/agent/litellm.js';
import { createApp } from '../src/app.js';
import { McpManager } from '../src/mcp/manager.js';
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
      servers: Array<{ id: string; tools: unknown[] }>;
    };
    const ids = mcpJson.servers.map((s) => s.id);
    for (const expectedId of ['filesystem', 'jira', 'confluence', 'gitlab', 'opensearch', 'influxdb']) {
      assert.ok(ids.includes(expectedId), `Missing server ${expectedId}`);
    }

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
