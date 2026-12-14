/**
 * The connections deleted a moment ago, still in `data.json` while their Undo
 * is offered (`useUndoDeleteStore`). A list read from the backend leaves them
 * out, so a reload does not bring them back on screen.
 */
export const pendingDeleteIds = new Set<string>();
