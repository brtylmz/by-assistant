import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeSplitPane,
  createInitialSplitLayout,
  maximizeSplitPane,
  openConversationInSplit,
  removeConversationFromLayout,
  selectConversationInLayout,
} from '../src/splitLayout.js';

test('split layout opens up to 4 conversations via drag/split and replaces hovered pane at capacity', () => {
  let layout = createInitialSplitLayout();

  layout = openConversationInSplit(layout, 'c1');
  assert.deepEqual(layout.paneIds, ['c1']);
  assert.equal(layout.focusedIndex, 0);

  layout = openConversationInSplit(layout, 'c2', 0);
  assert.deepEqual(layout.paneIds, ['c1', 'c2']);
  assert.equal(layout.focusedIndex, 1);

  layout = openConversationInSplit(layout, 'c3', 1);
  assert.deepEqual(layout.paneIds, ['c1', 'c2', 'c3']);
  assert.equal(layout.focusedIndex, 2);

  layout = openConversationInSplit(layout, 'c4', 2);
  assert.deepEqual(layout.paneIds, ['c1', 'c2', 'c3', 'c4']);
  assert.equal(layout.focusedIndex, 3);

  // 5th conversation dropped on pane 1 replaces pane 1 (max 4 panes)
  layout = openConversationInSplit(layout, 'c5', 1);
  assert.deepEqual(layout.paneIds, ['c1', 'c5', 'c3', 'c4']);
  assert.equal(layout.focusedIndex, 1);

  // Dragging an already-open conversation onto another pane swaps them cleanly
  layout = openConversationInSplit(layout, 'c4', 0);
  assert.deepEqual(layout.paneIds, ['c4', 'c5', 'c3', 'c1']);
  assert.equal(layout.focusedIndex, 0);
});

test('split layout focuses existing pane on select, closes panes, maximizes, and handles deletions', () => {
  let layout = { paneIds: ['c1', 'c2', 'c3'], focusedIndex: 0 };

  // Selecting an already-open conversation focuses its pane without duplicating it
  layout = selectConversationInLayout(layout, 'c3');
  assert.deepEqual(layout.paneIds, ['c1', 'c2', 'c3']);
  assert.equal(layout.focusedIndex, 2);

  // Closing a pane adjusts focus index safely
  layout = closeSplitPane(layout, 1);
  assert.deepEqual(layout.paneIds, ['c1', 'c3']);
  assert.equal(layout.focusedIndex, 1);

  // Deleting an open conversation closes its pane in split mode
  layout = removeConversationFromLayout(layout, 'c3', 'c1');
  assert.deepEqual(layout.paneIds, ['c1']);
  assert.equal(layout.focusedIndex, 0);

  // Deleting the sole open conversation falls back cleanly
  layout = removeConversationFromLayout(layout, 'c1', 'c9');
  assert.deepEqual(layout.paneIds, ['c9']);
  assert.equal(layout.focusedIndex, 0);

  // Maximizing keeps only the chosen pane
  layout = openConversationInSplit(layout, 'c10');
  layout = maximizeSplitPane(layout, 1);
  assert.deepEqual(layout.paneIds, ['c10']);
  assert.equal(layout.focusedIndex, 0);
});
