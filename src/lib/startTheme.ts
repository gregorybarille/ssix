/** The theme the window opened with, set by `public/start-theme.js` before the settings are read. */
export const startTheme = (): "light" | "dark" =>
  document.documentElement.classList.contains("light") ? "light" : "dark";
