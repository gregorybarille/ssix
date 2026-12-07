# More panes and detached windows (L2)

Design note for roadmap item L2, written before the code as the roadmap asks.
It ships in two pull requests: **L2a, more panes** (a tab holds a tree of
panes) and **L2b, detached windows** (a tab moves into a window of its own).
Spec `29-windows` covers both; L2a is built, L2b is the next step.

## L2a: more panes in a tab

### What the user gets

- **Split right** and **Split down** split the pane the keyboard was last in,
  in the tab on screen, instead of adding a second pane to the tab. Splits
  nest: a pane split right, then the right one split down, gives one pane on
  the left and two stacked on the right.
- A tab holds up to **8 panes**. At 8, the split items are disabled.
- **Closing a pane** gives its room to the other panes of its split; a split left with
  one pane is folded into its parent.
- **`Mod+Alt+Arrow`** moves the keyboard to the nearest pane in that
  direction, from a terminal. When there is no pane that way, a tab of one
  pane included, the key goes to the program as before.
- Broadcast input, the tab menu and the reconnect and close flows work as
  before, on every pane of the tab.

### How

- **Model.** `TerminalTab.mode` (`single | horizontal | vertical`, two panes
  at most) becomes `layout?: PaneLayout`, a tree whose leaves are session ids:
  `{ kind: "pane", sessionId }` or `{ kind: "split", direction, children }`.
  No layout means one row of the tab's panes, so a tab of one pane needs none.
  `panes` stays the flat list every other part of the app reads (broadcast,
  labels, reconnect, close guard); the tree only places them. Pure functions
  in `src/lib/paneLayout.ts` split, remove and rename leaves, and keep the two
  in step: a split in the direction of its parent joins the parent rather
  than nesting.
- **Terminals never remount.** xterm lives in its React component, and a
  remount would lose the scrollback. A tree of resizable panels would move a
  terminal to another parent each time a split nests or folds, so the tree
  holds only empty slots. Each tab renders its terminals flat, in an order
  that never changes, absolutely placed over their slots; a `ResizeObserver`
  on each slot writes its box straight to the terminal's wrapper, without a
  React render. Separators and minimum sizes come from
  `react-resizable-panels` as before; since the terminals are not inside the
  panels, each separator carries its own grab area above them, and each pane
  clips and scrolls what it shows, as the panel did.
- **Which pane splits.** The tab remembers the pane last focused in it
  (`focusedPaneId`, not saved); a new tab's only pane, or a closed focused
  pane, falls back to the last pane.
- **Moving the keyboard.** A terminal extension (`paneFocus.ts`) takes
  `Mod+Alt+Arrow` in `onKey`, since window shortcuts do not reach a terminal,
  and picks the pane whose box is nearest in that direction among those that
  overlap the current one across it.

### Limits

- 8 panes per tab. A divider stops a pane at 15% of the split it is in, or at
  90% shared out evenly once more than 6 sit side by side.
- A pane cannot be dragged to another place or tab; it is closed and opened
  again.
- On Linux desktops that switch workspaces with `Ctrl+Alt+Arrow` (GNOME, for
  one), the desktop takes the key first.
- `Mod+Alt+Arrow` works from a terminal. From a pane that failed to connect, or
  one showing a login prompt, the keyboard moves with `Tab` as usual.
- The sizes dragged with a divider are not saved. A pane split in place keeps
  the sizes around it; a split that gains a pane beside an existing one, or
  loses one, shares its room out again, and so does the split around it when
  the pane closed was the first of a nested split.

## L2b: detached windows (next pull request)

Proposed, to be settled before it is built:

- **Move to new window** in a tab's menu puts the tab in a window of its own;
  **Move back** in that window's tab menu returns it. A window holds one or
  more tabs, has no sidebar, and closes through the same question as closing
  its tabs.
- **No reconnect.** The backend swaps the session's output channel for one
  made in the new window (`ssh_attach_output`); the scrollback travels as
  text serialized from xterm (`@xterm/addon-serialize`) and is written before
  the live output resumes.
- Every window has its own broadcast group, shortcuts and overlays (each
  document has its own `overlayHost()`); settings and connections are read
  from the backend in each window and kept in step through an event.
