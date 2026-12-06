import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { preventReloadKey } from "./lib/noReload";
import "./styles/globals.css";

preventReloadKey();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
