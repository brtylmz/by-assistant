export const MAX_SPLIT_PANES = 4;

export interface SplitLayoutState {
  paneIds: (string | null)[];
  focusedIndex: number;
}

export function createInitialSplitLayout(): SplitLayoutState {
  return {
    paneIds: [null],
    focusedIndex: 0,
  };
}

/**
 * Selects a conversation in the currently focused pane.
 * If the conversation is already open in another pane, focuses that pane instead of duplicating it.
 */
export function selectConversationInLayout(
  state: SplitLayoutState,
  convId: string,
): SplitLayoutState {
  const existingIdx = state.paneIds.indexOf(convId);
  if (existingIdx !== -1) {
    return {
      ...state,
      focusedIndex: existingIdx,
    };
  }
  const nextPanes = [...state.paneIds];
  const targetIdx = Math.min(Math.max(0, state.focusedIndex), nextPanes.length - 1);
  nextPanes[targetIdx] = convId;
  return {
    paneIds: nextPanes,
    focusedIndex: targetIdx,
  };
}

/**
 * Adds a conversation as a new split pane (up to MAX_SPLIT_PANES = 4).
 * - If already open, focuses its existing pane (or moves it if targetIndex is provided).
 * - If only one empty pane ([null]) exists, fills it.
 * - If already at MAX_SPLIT_PANES, replaces targetIndex (or focusedIndex).
 */
export function openConversationInSplit(
  state: SplitLayoutState,
  convId: string,
  targetIndex?: number,
): SplitLayoutState {
  const existingIdx = state.paneIds.indexOf(convId);
  if (existingIdx !== -1) {
    if (
      targetIndex !== undefined &&
      targetIndex >= 0 &&
      targetIndex < state.paneIds.length &&
      targetIndex !== existingIdx
    ) {
      const swapped = [...state.paneIds];
      [swapped[existingIdx], swapped[targetIndex]] = [
        swapped[targetIndex],
        swapped[existingIdx],
      ];
      return {
        paneIds: swapped,
        focusedIndex: targetIndex,
      };
    }
    return {
      ...state,
      focusedIndex: existingIdx,
    };
  }

  // Fill empty single pane
  if (state.paneIds.length === 1 && state.paneIds[0] === null) {
    return {
      paneIds: [convId],
      focusedIndex: 0,
    };
  }

  // Add new pane if under max limit
  if (state.paneIds.length < MAX_SPLIT_PANES) {
    const insertAt =
      targetIndex !== undefined
        ? Math.min(Math.max(0, targetIndex + 1), state.paneIds.length)
        : state.paneIds.length;
    const nextPanes = [...state.paneIds];
    nextPanes.splice(insertAt, 0, convId);
    return {
      paneIds: nextPanes,
      focusedIndex: insertAt,
    };
  }

  // Already at max (4): replace target pane or focused pane
  const replaceAt =
    targetIndex !== undefined && targetIndex >= 0 && targetIndex < state.paneIds.length
      ? targetIndex
      : Math.min(Math.max(0, state.focusedIndex), state.paneIds.length - 1);
  const nextPanes = [...state.paneIds];
  nextPanes[replaceAt] = convId;
  return {
    paneIds: nextPanes,
    focusedIndex: replaceAt,
  };
}

/**
 * Replaces a specific pane's conversation (used for explicit replace or creating a new chat inside an empty pane).
 */
export function setPaneConversation(
  state: SplitLayoutState,
  paneIndex: number,
  convId: string | null,
): SplitLayoutState {
  if (paneIndex < 0 || paneIndex >= state.paneIds.length) return state;
  if (convId !== null) {
    const existingIdx = state.paneIds.indexOf(convId);
    if (existingIdx !== -1 && existingIdx !== paneIndex) {
      const swapped = [...state.paneIds];
      [swapped[existingIdx], swapped[paneIndex]] = [swapped[paneIndex], swapped[existingIdx]];
      return {
        paneIds: swapped,
        focusedIndex: paneIndex,
      };
    }
  }
  const nextPanes = [...state.paneIds];
  nextPanes[paneIndex] = convId;
  return {
    paneIds: nextPanes,
    focusedIndex: paneIndex,
  };
}

/**
 * Closes a pane by index. Always keeps at least 1 pane open.
 */
export function closeSplitPane(
  state: SplitLayoutState,
  paneIndex: number,
): SplitLayoutState {
  if (state.paneIds.length <= 1) return state;
  if (paneIndex < 0 || paneIndex >= state.paneIds.length) return state;
  const nextPanes = state.paneIds.filter((_, idx) => idx !== paneIndex);
  let nextFocus = state.focusedIndex;
  if (paneIndex < state.focusedIndex) {
    nextFocus -= 1;
  } else if (nextFocus >= nextPanes.length) {
    nextFocus = nextPanes.length - 1;
  }
  return {
    paneIds: nextPanes,
    focusedIndex: Math.max(0, nextFocus),
  };
}

/**
 * Keeps only the selected pane open (returns to single-pane mode).
 */
export function maximizeSplitPane(
  state: SplitLayoutState,
  paneIndex: number,
): SplitLayoutState {
  const safeIdx = Math.min(Math.max(0, paneIndex), state.paneIds.length - 1);
  return {
    paneIds: [state.paneIds[safeIdx] ?? null],
    focusedIndex: 0,
  };
}

/**
 * Removes a deleted conversation from any open pane.
 * - If multiple panes are open, closes the pane holding the deleted conversation.
 * - If only one pane is open and held the deleted conversation, replaces it with fallbackConvId (or null).
 */
export function removeConversationFromLayout(
  state: SplitLayoutState,
  deletedConvId: string,
  fallbackConvId: string | null,
): SplitLayoutState {
  const idx = state.paneIds.indexOf(deletedConvId);
  if (idx === -1) return state;
  if (state.paneIds.length > 1) {
    return closeSplitPane(state, idx);
  }
  return {
    paneIds: [fallbackConvId],
    focusedIndex: 0,
  };
}
