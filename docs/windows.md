# More panes and detached windows (L2)

Design note for roadmap item L2, written before the code as the roadmap asks.
It ships in two pull requests: **L2a, more panes** (a tab holds a tree of
panes) and **L2b, detached windows** (a tab moves into a window of its own).
Spec `29-windows` covers both; both are built.

## L2a: more panes in a tab

### What the user gets

- **Split right** and **Split down** split the pane the keyboard was last in,
  in the tab on screen, instead of adding a second pane to the tab. Splits
  nest: a pane split right, then the right one split down, gives one pane on
  the left and two stacked on the right.
- A tab holds up to **8 panes**. At 8, the split items are disabled.
- A **new broadcast group** opened from saved connections makes its tab split
  from the start, the hosts tiled (`gridLayout`): see
  [broadcast input](terminal-ux.md#broadcast-input).
- In a split, **each pane has a header**: its connection's name, a window
  button that moves that pane alone to another window (see below), and a cross
  that closes that pane alone (it asks first when the pane has a shell, as
  closing a tab does). A click on the name gives the pane the keyboard. A tab of
  one pane has no header: its tab closes it. The header takes a line or two
  from the terminal under it, so a first split also changes the row count of
  the pane that stays. A click on the cross of another pane leaves the
  keyboard in the pane you were typing in, also after the question it asks.
  A right-click on the header, or `Shift+F10` on one of its buttons, opens the
  pane's menu: **Maximize pane** (or **Show every pane**) and **Move to new
  window** first, then the terminal's own items, **Close pane** last, in the
  words of the buttons' titles. A right-click inside the pane's terminal opens
  the same menu.
- **Maximize pane** (the two arrows in a pane's header, its menu, `Mod+Shift+Enter`
  or the command palette, which says **Show every pane** while one is) shows
  that pane alone over the whole tab. Its header then says how many panes are
  hidden; the same button or keys bring them back. The panes behind stay
  connected and keep their size, and in a broadcast group they still receive
  what is typed. Splitting the tab, or closing the maximized pane, shows them
  all. Not saved.
- **Closing a pane** gives its room to the other panes of its split; a split left with
  one pane is folded into its parent.
- **`Mod+Alt+Arrow`** moves the keyboard to the nearest pane in that
  direction, from a terminal. When there is no pane that way, a tab of one
  pane or a maximized one included, the key goes to the program as before.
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
  again, or moved to another window and back, where it comes as a tab of its own.
- On Linux desktops that switch workspaces with `Ctrl+Alt+Arrow` (GNOME, for
  one), the desktop takes the key first.
- `Mod+Alt+Arrow` works from a terminal. From a pane that failed to connect, or
  one showing a login prompt, the keyboard moves with `Tab` as usual.
- The sizes dragged with a divider are not saved. A pane split in place keeps
  the sizes around it; a split that gains a pane beside an existing one, or
  loses one, shares its room out again, and so does the split around it when
  the pane closed was the first of a nested split.

## L2b: detached windows

### What the user gets

- **Move to new window**, the window button at the right of the tab bar (for
  the tab on screen) or an item of a terminal tab's menu (right-click the tab), puts
  the tab in a window of its own; **Move back to the main window**, the same button
  and item in that window, returns it, as a new tab at the end. The sessions stay
  connected, and the scrollback, the screen and the terminal's modes move with
  them (a program like `vim` or `top` keeps running; a program that asked for
  mouse reports keeps getting them in the form it asked for, and one that keeps
  a status line in place with a scroll region keeps it).
  What is typed or pasted in the moment the moved terminal waits for its
  scrollback is kept and sent once it has come: until then the terminal does
  not know what the shell asked for (a paste would lose its brackets). A
  snippet or broadcast input sent to it meanwhile waits its turn behind them.
  An arrow, Home or End typed then goes in the form the program asked for (as
  `vim` and `less` read them). If the scrollback never comes, the keys are sent
  and a paste is not, and a message says so; if the shell ended or dropped
  meanwhile, nothing kept is sent.
- Only a tab whose panes all show a live shell moves: the button is greyed out
  and the item left out while a pane connects, failed, reconnects, ended or asks a login question. A tab
  just moved in does not move on until its scrollback has come.
  A tab already on its way does not move twice: the item is left out and a
  second click on the button does nothing. A tab whose shell drops, or asks a
  question, while its new window opens stays where it is. A new window that
  ends up with none of the tab is closed again.
- **One pane of a split moves alone** with the window button in its header,
  beside its cross: it becomes a tab of its own in the new window (or back in
  the main one), and the panes that stay share its room. Only that pane has to
  show a live shell; the others may be connecting or failed. While a pane is on
  its way, nothing else of its tab moves. Broadcast follows the rule of a
  closed pane: the moved pane arrives outside any group, a tab left with
  one pane leaves its group, and a group left with one pane ends.
- A connection's row menu has **Open in new window**: the connection opens in
  a new tab here and, once its shell is live, moves to a window of its own as
  Move to new window would move it; a login question is answered here first.
- A detached window has the title bar and the terminal tabs, with no sidebar,
  no Settings and no **+** menu: it opens no connections. Its tab menu has no
  **Browse files** (the Files view is in the main window), and **Edit** on a
  failed pane opens the form in the main window.
- Broadcast, find, highlighted words, the terminal's right-click menu, the `Mod+1`…`Mod+9`
  tab keys, next and previous tab, `Mod+W` and `Mod+Alt+Arrow` work in each window for its own tabs. Settings saved in
  the main window change the look of every window.
- Closing a detached window asks, as closing its tabs does, and ends its
  sessions. Closing the main window ends the app: its question counts the
  shells in other windows too. A window whose last tab closes or moves back
  closes by itself.

### How

- **Each session belongs to a window.** The output of a session goes through
  `SessionOutput` (`ssh/output.rs`): the channel of the window showing it and that
  window's label. A reload ends only the sessions of the window that reloaded
  (`SshState::disconnect_window`, from `on_page_load`), and a detached window
  closed ends its own (`windows::destroyed`). A connect begun before a reload
  is refused per window (`SshState::page(window)`).
- **No reconnect.** The target window makes a channel and calls
  `ssh_attach_output`, which swaps it in under the output's lock. The old
  channel's last message is `moved`, so everything sent before it is in the
  old window. Login questions and a reconnect go through the same output, so
  they follow the move.
- **The hand-over** (`src/services/windowMove.ts`): the source sends the tab to the
  target (`ssix:tab:adopt`); the target attaches each session's output, holding
  what arrives (`OutputSink.hold`), and answers with the sessions it took
  (`ssix:tab:adopted`). For each, once `moved` has arrived, the source lets its
  terminal finish parsing, serializes it with `@xterm/addon-serialize` (plus
  the mouse report encoding, a hidden cursor and the scroll region, which the
  addon leaves out) and
  sends the text (`ssix:tab:scrollback`); the target writes it first, then the
  held output. The source acknowledges every byte its terminal took before it
  forgets the session (`handOverOutput`): left owed, each move would bring the
  backend's output pause nearer until the shell stopped for good. A pane the target could not take stays where it was. A new
  window is opened by `open_detached_window` (label `detached-N`) and says when
  its page can take a tab (`ssix:window:ready`).
- `main.tsx` shows `DetachedApp` in a window whose label is not `main`. Each
  window has its own stores, so its broadcast groups, shortcuts and overlays
  (`overlayHost()` is per document) are its own. `save_settings` emits
  `ssix:settings:changed` with what was saved, which a detached window takes.

### Limits

- A scrollback that does not arrive within 10 seconds is left out: the
  terminal goes on with the live output only.
- A window that does not answer a move within 20 seconds is left open, since
  it may have taken sessions: empty if it took none. If it took some, the
  window the tab came from reports the move failed and keeps a copy of the tab
  that no longer receives output; closing that copy ends the session.
- The serialized scrollback is what xterm keeps (10 000 lines), sent as one
  message; a very wide, very colorful scrollback is several megabytes.
- Connections edited in the main window are not sent to detached windows: a
  pane there keeps the connection it was opened with, as a pane in the main
  window does until it reconnects.
- Detached windows are not restored when the app starts again, and their size
  and place are not saved.
