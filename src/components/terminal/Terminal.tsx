import { errorMessage } from "@/lib/errors";
import { bundledFontReady, isBundledFontLoaded } from "@/lib/bundledFont";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { keyboardIsInItsTab, keyboardIsOnTabs, isPanelOpen, nobodyTypingElsewhere } from "@/lib/focus";
import { detectPlatform } from "@/lib/platform";
import { invoke } from "@/lib/tauri";
import { attachOutput } from "@/lib/terminalOutput";
import {
  activeSessionId,
  isHeldEnter,
  registerTerminal,
  unregisterTerminal,
} from "@/services/terminalRegistry";
import { terminalAppearance } from "@/lib/terminalTheme";
import { AppSettings, Connection } from "@/types";
import { clipboardKeyAction } from "./clipboardKeys";
import { shellEnded } from "./endedShell";
import {
  runTerminalCreate,
  runTerminalData,
  runTerminalKey,
  runTerminalOutput,
  type TerminalExtensionContext,
} from "./extensions";
import "./registerExtensions";
import "@xterm/xterm/css/xterm.css";

/** Lines kept above the viewport. xterm's default (1000) is low for an SSH client. */
const SCROLLBACK_LINES = 10_000;

interface TerminalProps {
  sessionId: string;
  /**
   * Whether this pane is on screen: its tab is active and the Terminals view is
   * showing. A hidden terminal stays mounted, so it keeps its scrollback and
   * modes and goes on receiving output.
   */
  isVisible: boolean;
  settings?: AppSettings;
  /**
   * The saved connection behind this session, as it is now: its font and
   * colours apply live. Also passed on to terminal extensions.
   */
  connection?: Connection;
}

interface TerminalPasteDetail {
  text: string;
  /** Session under the cursor when the paste was requested. */
  sessionId?: string;
}

/**
 * GPU rendering when the WebView offers WebGL; the DOM renderer stays in place
 * otherwise. A webview keeps about 16 contexts and takes the oldest away for a new
 * one: the DOM renderer takes over then too, and `lost` says a new one is wanted.
 */
function loadWebglRenderer(term: XTerm, lost: RefObject<boolean>) {
  try {
    // Keeping the drawing buffer lets a screenshot read the canvas: without it
    // the buffer is cleared once shown, and the picture has no terminal text.
    const webgl = new WebglAddon(true);
    webgl.onContextLoss(() => {
      webgl.dispose();
      lost.current = true;
    });
    term.loadAddon(webgl);
  } catch {
    // WebGL unavailable — DOM renderer.
  }
}

/**
 * Keep xterm from drawing a terminal off screen. It pauses by itself, but for one
 * thing: each line that scrolls has the selection drawn again, for which its DOM
 * renderer (no WebGL, or more terminals than it has contexts for) draws every row
 * and measures every letter anew, as nothing has a size there. Output in a dozen
 * such tabs stopped the whole app. Returns what draws the last one missed, once
 * the terminal is on screen again.
 */
function holdDrawingOffScreen(term: XTerm, visible: RefObject<boolean>): () => void {
  type Draw = (...selection: unknown[]) => void;
  // Private, as for xterm's own addons.
  const renderer = (term as unknown as { _core?: { _renderService?: { handleSelectionChanged: Draw } } })
    ._core?._renderService;
  if (!renderer) return () => {};
  const draw = renderer.handleSelectionChanged.bind(renderer);
  let missed: Parameters<Draw> | null = null;
  renderer.handleSelectionChanged = (...selection) => {
    missed = visible.current ? null : selection;
    if (!missed) draw(...selection);
  };
  return () => {
    if (missed) draw(...missed);
    missed = null;
  };
}

export function Terminal({ sessionId, isVisible, settings, connection }: TerminalProps) {
  const termRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const webglLostRef = useRef(false);
  const drawMissedRef = useRef(() => {});
  // Read through the extension context so a settings change reaches
  // extensions live, without requiring the terminal to remount.
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  // For the listeners of the [sessionId] effect below. A layout effect, because
  // the resize that hiding a terminal causes fires before a plain effect would.
  const isVisibleRef = useRef(isVisible);
  useLayoutEffect(() => {
    isVisibleRef.current = isVisible;
  }, [isVisible]);

  /**
   * Fit xterm to its pane and tell the server. A hidden pane has no size: the
   * fit addon's minimum would make it 2x1, reflow the scrollback to that and
   * resize the shell under a running program. So a hidden terminal keeps its
   * size, and the fit on showing it catches up.
   */
  const fitToPane = useCallback(() => {
    const term = xtermRef.current;
    const pane = termRef.current;
    if (!term || !pane || !isVisibleRef.current) return;
    if (pane.clientWidth === 0 || pane.clientHeight === 0) return;
    try {
      fitAddonRef.current?.fit();
      invoke("ssh_resize", { sessionId, cols: term.cols, rows: term.rows }).catch(() => {});
    } catch {
      // ignore resize errors
    }
  }, [sessionId]);

  // On screen: refit, and take the keyboard. Off screen: let go of the keyboard,
  // or typing in the view that replaced this terminal would reach its shell.
  useEffect(() => {
    const term = xtermRef.current;
    if (!term) return;
    if (!isVisible) {
      term.textarea?.blur();
      return;
    }
    // Only on being shown, so terminals on screen cannot keep taking each other's.
    if (webglLostRef.current) {
      webglLostRef.current = false;
      loadWebglRenderer(term, webglLostRef);
    }
    drawMissedRef.current();
    // Small delay so the DOM has painted with display:block
    const timer = setTimeout(() => {
      fitToPane();
      // A split tab shows two terminals: the keyboard goes back to the one that
      // had it. A panel beside them keeps it, and so does a login prompt in the
      // other pane, which took it as the tab came on screen. So do the tabs
      // while the arrow keys move through them.
      if (isPanelOpen() || keyboardIsInItsTab(termRef.current) || keyboardIsOnTabs()) return;
      const active = activeSessionId();
      if (active === null || active === sessionId) term.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [isVisible, sessionId, fitToPane]);

  const { fontFamily, fontSize, theme } = terminalAppearance(connection, settings);

  // Font changes need a measurement, which a hidden terminal cannot take (xterm
  // keeps the old cell size), so they wait until it is shown.
  useEffect(() => {
    const term = xtermRef.current;
    if (!term || !isVisible) return;
    if (term.options.fontSize === fontSize && term.options.fontFamily === fontFamily) return;
    term.options.fontSize = fontSize;
    term.options.fontFamily = fontFamily;
    fitToPane();
  }, [fontSize, fontFamily, isVisible, fitToPane]);

  // Swap the colour scheme live when the app theme or the connection's scheme changes.
  useEffect(() => {
    const term = xtermRef.current;
    if (term) term.options.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!termRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      scrollback: SCROLLBACK_LINES,
      fontSize,
      fontFamily,
      theme,
      // A right-click opens the terminal's menu. On macOS xterm would select the word
      // under the mouse first: its Copy would copy that word, and auto-copy would put
      // it on the clipboard its Paste reads.
      rightClickSelectsWord: false,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(termRef.current);

    // Before the first fit: the two renderers size their cells differently.
    loadWebglRenderer(term, webglLostRef);
    drawMissedRef.current = holdDrawingOffScreen(term, isVisibleRef);

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;
    registerTerminal(sessionId, term);
    fitToPane();

    // Opened before the bundled font came: measure and draw again with it.
    let disposed = false;
    if (!isBundledFontLoaded()) {
      void bundledFontReady.then(() => {
        if (disposed) return;
        // The same value again would change nothing, so xterm would not measure.
        const family = term.options.fontFamily;
        term.options.fontFamily = "monospace";
        term.options.fontFamily = family;
        term.clearTextureAtlas();
        fitToPane();
      });
    }

    /**
     * `clipboardKeyAction` decides which keys copy and paste. Those send
     * nothing to the program, with or without a selection to copy.
     *
     * In-app panels are non-modal, so xterm's hidden textarea can keep
     * focus while a panel is open. Never forward keystrokes in that state,
     * nor to a terminal off screen, on keypress as well: xterm sends printable
     * keys and Enter from there when it was told to skip their keydown.
     */
    term.attachCustomKeyEventHandler((e) => {
      if (isHeldEnter(sessionId, e)) {
        // Without this the browser goes on to fire keypress, and xterm sends that.
        e.preventDefault();
        return false;
      }
      if (e.type === "keyup") return true;
      if (isPanelOpen() || !isVisibleRef.current) {
        if (e.type === "keypress") e.preventDefault();
        return false;
      }
      if (e.type !== "keydown") return true;
      if (!runTerminalKey(extensionContext, e)) return false;
      const clipboardKey = clipboardKeyAction(e, detectPlatform());
      if (!clipboardKey) return true;
      // The webview would act on it too: paste a second time through xterm's
      // textarea, empty the clipboard copying the cleared selection, or open
      // its dev tools on Ctrl+Shift+C.
      e.preventDefault();
      if (clipboardKey === "selectAll") {
        // Scrollback included: the copy key then copies it all.
        term.selectAll();
      } else if (clipboardKey === "copy") {
        const selection = term.getSelection();
        if (selection) {
          navigator.clipboard.writeText(selection).catch(() => {});
          term.clearSelection();
        }
      } else {
        navigator.clipboard
          .readText()
          .then((text) => { if (text) term.paste(text); })
          .catch(() => {});
      }
      return false;
    });

    /**
     * Surface ssh_write failures inline. A rejected ssh_write means the
     * backend session is gone; render one red banner per session rather
     * than one per keystroke. The `closed` notification follows shortly
     * on the output channel and marks the pane as ended.
     */
    const extensionContext: TerminalExtensionContext = {
      term,
      sessionId,
      get settings() {
        return settingsRef.current;
      },
    };

    let writeFailed = false;
    // Set by `closed` below: a key pressed in a shell that ended goes nowhere, and
    // says nothing (the bar over the pane already does).
    let ended = false;
    const send = (data: string, binary?: true) => {
      if (ended) return;
      invoke("ssh_write", { sessionId, data, binary }).catch((err) => {
        if (!writeFailed) {
          writeFailed = true;
          const msg = err ? errorMessage(err) : "session lost";
          term.write(`\r\n\x1b[31mInput dropped — SSH session lost: ${msg}\x1b[0m\r\n`);
        }
      });
    };
    const dataDisposable = term.onData((input) => {
      const data = runTerminalData(extensionContext, input);
      if (data !== null) send(data);
    });
    // xterm sends a mouse report in the classic encoding (a program that asked
    // for the mouse but not for SGR reports) here and not through `onData`:
    // one char per byte. It describes this pane only, so no extension sees it.
    const binaryDisposable = term.onBinary((report) => send(report, true));

    // Before the output is attached below: buffered output replays at once.
    const disposeExtensions = runTerminalCreate(extensionContext);

    // Paste from the terminal's menu (`TerminalMenu.tsx`), with the session id of
    // the pane right-clicked. Only that terminal pastes.
    const pasteHandler = (e: Event) => {
      const { text, sessionId: target } = (e as CustomEvent<TerminalPasteDetail>).detail;
      if (text && target === sessionId) term.paste(text);
    };
    window.addEventListener("ssix:terminal-paste", pasteHandler);

    // Shell output and error / closed notifications: both arrive in order
    // over the IPC channel created at connect time, buffered by the sink
    // until this terminal attaches, so nothing is lost on a late mount.
    const detachOutput = attachOutput(sessionId, {
      write: (bytes, done) => {
        term.write(bytes, done);
        runTerminalOutput(extensionContext, bytes);
      },
      onEvent: (event) => {
        if (event.kind === "error") {
          term.write(`\r\n\x1b[31mSSH Error: ${event.error.message}\x1b[0m\r\n`);
        } else {
          ended = true;
          term.write("\r\n\x1b[33mConnection closed.\x1b[0m\r\n");
          // The pane stays, with Reconnect and Close along its top (see `PaneView`),
          // or goes with its shell when the settings say so.
          shellEnded(extensionContext, event.exit_status);
        }
      },
    });

    const resizeObserver = new ResizeObserver(fitToPane);
    resizeObserver.observe(termRef.current);

    // The effect above ran before this terminal existed, so opening is up to this one.
    if (isVisibleRef.current && !isPanelOpen() && nobodyTypingElsewhere(termRef.current)) {
      term.focus();
    }

    return () => {
      disposed = true;
      dataDisposable.dispose();
      binaryDisposable.dispose();
      disposeExtensions();
      window.removeEventListener("ssix:terminal-paste", pasteHandler);
      detachOutput();
      resizeObserver.disconnect();
      unregisterTerminal(sessionId);
      term.dispose();
    };
  }, [sessionId]);

  return (
    <div
      className="absolute inset-0"
      style={{ display: isVisible ? "flex" : "none", flexDirection: "column" }}
      data-testid="terminal-container"
      data-session-id={sessionId}
    >
      <div
        ref={termRef}
        className="flex-1 min-h-0 p-1"
        style={{ backgroundColor: theme.background }}
      />
    </div>
  );
}
