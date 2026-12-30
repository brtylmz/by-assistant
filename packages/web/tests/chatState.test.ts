import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '@by-assistant/shared';
import {
  applyStreamEvent,
  createInitialMultiChatState,
  finishConversationRun,
  removeConversationState,
  setConversationMessages,
  startConversationRun,
} from '../src/chatState.js';

function makeMsg(id: string, role: 'user' | 'assistant', content: string): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}

test('parallel SSE streams for two conversations remain strictly isolated without cross-chat leakage', () => {
  let state = createInitialMultiChatState();

  state = startConversationRun(
    state,
    'conv-a',
    makeMsg('ua-1', 'user', 'A sorusu'),
    makeMsg('sa-1', 'assistant', ''),
  );
  state = startConversationRun(
    state,
    'conv-b',
    makeMsg('ub-1', 'user', 'B sorusu'),
    makeMsg('sb-1', 'assistant', ''),
  );

  // Interleaved events arrive for conv-a and conv-b
  state = applyStreamEvent(state, 'conv-a', {
    type: 'run_started',
    runId: 'run-a',
    conversationId: 'conv-a',
    messageId: 'ma-1',
  });
  state = applyStreamEvent(state, 'conv-b', {
    type: 'run_started',
    runId: 'run-b',
    conversationId: 'conv-b',
    messageId: 'mb-1',
  });

  state = applyStreamEvent(state, 'conv-a', {
    type: 'text_delta',
    delta: 'A cevabı ',
  });
  state = applyStreamEvent(state, 'conv-b', {
    type: 'text_delta',
    delta: 'B cevabı ',
  });

  // Approval required only in conv-b
  state = applyStreamEvent(state, 'conv-b', {
    type: 'tool_approval_required',
    approvalId: 'appr-b',
    toolCall: {
      id: 'tc-b',
      serverId: 'concourse',
      serverLabel: 'Concourse',
      toolName: 'trigger_job',
      risk: 'write',
      args: { job: 'deploy-prod' },
      status: 'pending_approval',
      startedAt: new Date().toISOString(),
    },
  });

  assert.equal(state.streamsByConv['conv-a']?.pendingApproval, null);
  assert.equal(state.streamsByConv['conv-b']?.pendingApproval?.approvalId, 'appr-b');

  // Fetching conv-a messages while conv-a is streaming must NOT wipe its optimistic message
  state = setConversationMessages(state, 'conv-a', [], { preserveIfRunning: true });
  assert.equal(state.messagesByConv['conv-a']?.length, 1);

  // conv-a completes first while conv-b continues streaming
  const doneA = makeMsg('ma-1', 'assistant', 'A cevabı tamam.');
  state = applyStreamEvent(state, 'conv-a', {
    type: 'done',
    message: doneA,
    conversationTitle: 'Chat A',
  });

  assert.equal(state.streamsByConv['conv-a'], undefined);
  assert.equal(state.messagesByConv['conv-a']?.map((m) => m.content).join('|'), 'A sorusu|A cevabı tamam.');
  assert.ok(state.streamsByConv['conv-b'], 'conv-b must remain streaming after conv-a finishes');
  assert.equal(state.streamsByConv['conv-b']?.streamingMessage.content, 'B cevabı ');

  // conv-b resolves approval and completes
  state = applyStreamEvent(state, 'conv-b', {
    type: 'tool_approval_resolved',
    approvalId: 'appr-b',
    toolCallId: 'tc-b',
    decision: 'approve',
  });
  assert.equal(state.streamsByConv['conv-b']?.pendingApproval, null);

  const doneB = makeMsg('mb-1', 'assistant', 'B cevabı tamam.');
  state = applyStreamEvent(state, 'conv-b', {
    type: 'done',
    message: doneB,
    conversationTitle: 'Chat B',
  });

  assert.equal(state.streamsByConv['conv-b'], undefined);
  assert.equal(state.messagesByConv['conv-b']?.map((m) => m.content).join('|'), 'B sorusu|B cevabı tamam.');

  // Removing conv-a leaves conv-b intact
  state = removeConversationState(state, 'conv-a');
  assert.equal(state.messagesByConv['conv-a'], undefined);
  assert.equal(state.messagesByConv['conv-b']?.length, 2);

  // Finish with error sets error only on target conversation
  state = finishConversationRun(state, 'conv-b', 'Bağlantı hatası');
  assert.equal(state.errorsByConv['conv-b'], 'Bağlantı hatası');
  assert.equal(state.errorsByConv['conv-a'], undefined);
});

test('startConversationRun with truncateFromIndex replaces messages from edited user turn', () => {
  let state = createInitialMultiChatState();
  state = setConversationMessages(state, 'conv-edit', [
    makeMsg('u1', 'user', 'İlk soru'),
    makeMsg('a1', 'assistant', 'İlk cevap'),
    makeMsg('u2', 'user', 'İkinci soru'),
    makeMsg('a2', 'assistant', 'İkinci cevap'),
  ]);
  state = setConversationMessages(state, 'conv-other', [
    makeMsg('ou1', 'user', 'Diğer sohbet'),
  ]);

  state = startConversationRun(
    state,
    'conv-edit',
    makeMsg('u2-edited', 'user', 'Düzenlenmiş ikinci soru'),
    makeMsg('draft-a2', 'assistant', ''),
    { truncateFromIndex: 2 },
  );

  assert.deepEqual(
    state.messagesByConv['conv-edit']?.map((m) => m.content),
    ['İlk soru', 'İlk cevap', 'Düzenlenmiş ikinci soru'],
  );
  assert.ok(state.streamsByConv['conv-edit']);
  assert.deepEqual(
    state.messagesByConv['conv-other']?.map((m) => m.content),
    ['Diğer sohbet'],
  );
});

test('thinking_delta and promote_to_thinking keep interim narration separate from final answer', () => {
  let state = createInitialMultiChatState();
  state = startConversationRun(
    state,
    'conv-think',
    makeMsg('u1', 'user', 'Logları analiz et'),
    makeMsg('draft-a1', 'assistant', ''),
  );

  state = applyStreamEvent(state, 'conv-think', {
    type: 'thinking_delta',
    delta: 'Önce hangi araca bakacağıma karar vereyim.',
  });
  state = applyStreamEvent(state, 'conv-think', {
    type: 'text_delta',
    delta: 'Loglara bakıyorum...',
  });
  state = applyStreamEvent(state, 'conv-think', {
    type: 'promote_to_thinking',
  });
  assert.equal(state.streamsByConv['conv-think']?.streamingMessage.content, '');
  assert.equal(
    state.streamsByConv['conv-think']?.streamingMessage.thinking,
    'Önce hangi araca bakacağıma karar vereyim.\n\nLoglara bakıyorum...',
  );

  state = applyStreamEvent(state, 'conv-think', {
    type: 'text_delta',
    delta: 'Sonuç: hata yok.',
  });
  assert.equal(state.streamsByConv['conv-think']?.streamingMessage.content, 'Sonuç: hata yok.');

  state = applyStreamEvent(state, 'conv-think', {
    type: 'done',
    conversationTitle: 'Logları analiz et',
    message: {
      id: 'a1',
      role: 'assistant',
      content: 'Sonuç: hata yok.',
      thinking: 'Önce hangi araca bakacağıma karar vereyim.\n\nLoglara bakıyorum...',
      thinkingDurationMs: 1200,
      createdAt: new Date().toISOString(),
    },
  });
  const saved = state.messagesByConv['conv-think']?.[1];
  assert.equal(saved?.content, 'Sonuç: hata yok.');
  assert.equal(
    saved?.thinking,
    'Önce hangi araca bakacağıma karar vereyim.\n\nLoglara bakıyorum...',
  );
  assert.equal(saved?.thinkingDurationMs, 1200);
});
