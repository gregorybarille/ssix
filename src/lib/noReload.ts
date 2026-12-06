/**
 * F5 reloads the page in WebView2, and a reloaded page knows no session, so
 * every terminal and forward ends (see `on_page_load` in `lib.rs`). Cancelled
 * in the capture phase, before any handler can stop it; a terminal still gets
 * the key, since xterm does not skip a cancelled event. Ctrl or Shift+F5 still
 * reloads, for whoever means it.
 */
export function preventReloadKey(target: Window = window): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "F5" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) e.preventDefault();
  };
  target.addEventListener("keydown", onKeyDown, true);
  return () => target.removeEventListener("keydown", onKeyDown, true);
}
