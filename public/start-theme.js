// The theme of the window's address (`first_look` in src-tauri/src/window.rs), before the
// first paint: the app's own script runs after it. `useApplySettings` has the say later.
document.documentElement.classList.add(
  new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark",
);
