import { autoCopySelection } from "./autoCopySelection";
import { broadcastInput } from "./broadcastInput";
import { commandSuggest } from "./commandSuggest";
import { commandWatch } from "./commandWatch";
import { endedShell } from "./endedShell";
import { registerTerminalExtension } from "./extensions";
import { keywordHighlight } from "./keywordHighlight";
import { paneFocus } from "./paneFocus";
import { pasteGuard } from "./pasteGuard";
import { shellIntegration } from "./shellIntegration";
import { terminalLinks } from "./terminalLinks";
import { terminalSearch } from "./terminalSearch";
import { windowKeys } from "./windowKeys";

/**
 * Every terminal extension, in the order their hooks run. `Terminal.tsx`
 * imports this file for its effect. Add yours under your stream's anchor.
 */
// First: nothing typed into the pane of a shell that ended reaches the others.
registerTerminalExtension(endedShell);
registerTerminalExtension(autoCopySelection);
// roadmap:terminal-ux
registerTerminalExtension(terminalSearch);
registerTerminalExtension(terminalLinks);
registerTerminalExtension(keywordHighlight);
registerTerminalExtension(shellIntegration);
registerTerminalExtension(paneFocus);
registerTerminalExtension(windowKeys);
// Before broadcast, so the other pane gets the cleaned text too.
registerTerminalExtension(pasteGuard);
// After it: it sees what is sent.
registerTerminalExtension(commandWatch);
registerTerminalExtension(commandSuggest);
registerTerminalExtension(broadcastInput);
