import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { DetachedApp } from "./DetachedApp";
import { isDetachedWindow } from "./lib/windowLabel";
import { preventReloadKey } from "./lib/noReload";
import "./styles/globals.css";

preventReloadKey();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* A detached window shows moved terminal tabs only (`docs/windows.md`). */}
    {isDetachedWindow() ? <DetachedApp /> : <App />}
  </React.StrictMode>
);
