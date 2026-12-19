# Terminal UX

Find in scrollback, copy and paste, clickable links, broadcast input across tabs,
highlighted words, the last command, shell integration, a look per connection, and terminals that keep their state while another view is
on screen. `Mod` is `Cmd` on macOS and `Ctrl` everywhere else.

Everything here is a terminal extension under `src/components/terminal/`,
except what an extension cannot reach: see the end of this page.

## Off screen

A terminal stays mounted while another tab or view is on screen, so its
scrollback, its modes and any program in it are exactly as they were when you
come back.

- Output that arrives meanwhile lands in the scrollback, and nothing is drawn for
  it. xterm pauses a hidden terminal except for its selection, which it draws again
  at each scrolled line; `holdDrawingOffScreen` in `Terminal.tsx` holds that back
  (a private method of xterm: a test says if an upgrade renames it).
- It keeps its size. A hidden pane has no size of its own, so a terminal off
  screen is not fitted and sends the server no resize. It refits when shown.
- It keeps its WebGL renderer, so coming back is immediate. A webview keeps about 16
  WebGL contexts and takes one away for each new one past that. A terminal that
  lost its context this way uses the slower DOM renderer until it is next shown,
  when it gets a new one; scrollback and scroll position are not part of the
  renderer. One that loses it on screen, with more than that many on screen, stays
  on the DOM renderer until then too.
- It holds no keyboard. Keys typed in the view that replaced it stay there, and
  shortcuts do not reach it.
- When it comes back it takes the keyboard again, unless a side panel has it or a
  login prompt in another pane just took it. In a split tab that is the pane
  that last had it.
- Dropped connections keep reconnecting, and the status is there on return. See
  [Session resilience](session-resilience.md).
- A shell that ends off screen does not interrupt you. The terminal asks about
  closing it when it is next shown. This also goes for a tab in the background.
- Several shells of a split can end while it is off screen. Each gets its question, one
  after the other, and neither replaces a question already open.

A terminal that just opened takes the keyboard too, unless a side panel has it or
you are typing somewhere else by the time it connects. In a split, that puts it in
the new pane unless you have gone back to typing in the old one.

Splitting a pane, or closing one, leaves every other terminal of the tab as it
is, however the splits nest or fold (see [More panes](windows.md)): same scrollback, same screen, and it remembers what the program in
it asked for. Only its size changes. Dismissing a pane that failed gives that
terminal the keyboard, unless a side panel has it or you are typing somewhere else.

## Find

`Cmd+F` on macOS, or `Ctrl+Shift+F` on Linux and Windows, opens the find bar on the
visible pane that last had the keyboard. **Find…** in the terminal's menu (and in
the command palette) does the same, for the pane right-clicked.

| Key | Action |
|---|---|
| `Enter` | Next match |
| `Shift+Enter` | Previous match |
| `Escape` | Close, and give the keyboard back to the terminal |

The same shortcut again brings the keyboard back to an open bar. It does nothing outside
the Terminals view or while a side panel is open, and the bar closes when its
pane is hidden. It says how many matches there are, up to 1000 (it can still move
beyond those), and **No matches** in words. It covers a corner of the pane rather
than taking a row, which would resize the session for the length of a search.

`Ctrl+F` stays with the terminal on every platform: it is readline's "forward one
character", and programs such as `less` and `vim` have their own use for it.

While the bar is open, moving between matches does not trigger
**auto-copy on selection**.

## Copy and paste

| | macOS | Linux and Windows |
|---|---|---|
| Copy the selection | `Cmd+C` | `Ctrl+Shift+C` |
| Select all, scrollback included | `Cmd+A` | `Ctrl+Shift+A` |
| Paste | `Cmd+V` | `Ctrl+Shift+V` |
| The terminal's menu | Right-click, the menu key or `Shift+F10` | Right-click, the menu key or `Shift+F10` |

**A right-click inside a terminal** opens its menu, for that pane: **Copy** (with
text selected), **Paste**, **Select all**, **Find…**, **Copy last output**, **Copy last
command** and **Save output…**. In a split it starts with the buttons of the pane's
header, **Maximize pane** (or **Show every pane**) and **Move to new window**, and
ends with **Close pane**; a right-click on that header opens the same menu. The
tab's right-click menu has Select all, the two Copy last and Save output… too,
with the tab's own actions. Paste is left out of a shell that ended. A program in
the terminal no longer gets `Shift+F10`: it opens the menu.

A tab's right-click menu has the same **Select all**, and **Save output…**, which
writes everything the terminal holds (its scrollback, up to 10 000 lines, and the
screen) to a text file you choose. On a split, both act on the pane the keyboard
was last in, and say which. Neither needs anything on the server: they read what
the terminal already shows.

- A line the window was too narrow for, and wrapped, is one line in the file
  again; spaces at the ends of lines and the blank rows under the prompt are left
  out. Colors and other formatting are not kept.
- With a full-screen program up (`vim`, `less`), the file has the shell's output
  from before it, not the program's screen.
- The text is taken when you choose **Save output…**: what the session prints
  while the dialog is open is not in it.
- Only you can read the file (mode 0600 on macOS and Linux), as with a session
  log: output can hold secrets a command printed. A toast says where it went, or
  why it could not be saved, in a detached window too. Picking a link saves to
  the file it points at, and keeps the link.
- **Select all** on a tab not on screen brings it on screen first.
- A pane whose connection dropped keeps its terminal, so its output can still be
  saved.

A right-click leaves the selection as it is. It does not select the word under the
mouse, as macOS terminals usually do: **Copy** copies what you selected, and with
auto-copy on, that word would replace what you copied.

**Copy selection to clipboard automatically**, off by default, copies a selection as
soon as you finish it, in a terminal and anywhere else in the app. Outside a terminal
that is when the mouse button or key comes up, and only for a selection that changed.
It never copies from an input, a text area or anything else editable, passwords
included: you select a field's text to paste over it. Text that cannot be selected
in the first place, such as the title bar, list rows in the folder tree and the Files
view, and field labels, stays out of it.

Plain `Ctrl+C` and `Ctrl+V` always go to the program, with or without a selection:
`Ctrl+C` interrupts it, and `Ctrl+V` is readline's quoted insert and vim's
block-visual. Copying clears the selection. With nothing selected, the copy key does
nothing and sends the program nothing.

**A paste cannot run anything by ending its own brackets.** Control characters are
removed from it, other than tabs and line breaks, under the same rule as
[a snippet](snippets.md#line-breaks-and-control-characters). So text on the clipboard
holding `ESC [ 201 ~` stays text. Line breaks are sent as `\r`, and a program that has
asked for bracketed paste keeps them as text until you press Enter.

A program that has not asked for it takes a paste as typed: each line break is Enter,
as it is in any terminal. Control characters are removed there too, except when the
paste starts with an escape, or is one control character alone: those cannot be told
apart from a key or from the terminal's answer to a query, so they go as they are.

## Links

Terminal output is untrusted, whatever server it came from, so a link in it
is treated as such.

- **Only `http` and `https` open**, in the default browser. Anything else
  (`file:`, `javascript:`, `data:`, `mailto:`, a custom scheme) is refused and
  logged. A URL containing whitespace or a control character is refused too. The
  check runs twice: in `parseExternalUrl`, and in the shell plugin's `open` scope
  in `tauri.conf.json`.
- **It takes `Mod+click`**, so a stray click on output never opens a browser.
  A plain click still selects text as usual. On macOS it is `Cmd`, since
  `Ctrl+click` is a right-click there.
- **The target is shown before anything opens.** While the mouse is over a link,
  a hint in the corner of the pane shows where it really goes.

URLs in the text open directly, since what you read is where they go. Three kinds
of link ask first and name the real host:

- An **OSC 8 hyperlink**, always. A server chooses its visible text and its target
  separately, so the text can name another site entirely.
- A URL with a **user name or password**: `https://bank.example@evil.example/`
  goes to `evil.example`.
- A host with a **non-ASCII (IDN) label**, which the browser reaches as
  punycode: `https://gіthub.com` with a Cyrillic `і` is `xn--gthub-n2e.com`, not
  GitHub. The confirmation shows the punycode name.

A hyperlink with another scheme is not offered as a link at all.

## Broadcast input

Broadcast sends what you type in one pane to other panes too, for example to run
the same command on several servers. It works on a **group of tabs**: what you
type in any pane of a tab in the group goes to every pane of every tab in it,
split tabs included. Nothing is in a group at first. Each window has its own
groups: a [detached window](windows.md)'s tabs neither send to nor receive from
the main window's.

**A group is two panes at least**: one pane alone is no broadcast. A group that
would hold one pane does not start, and a group left with one ends, the pane
left being outside like any other: when its other tab is closed, taken out,
split, or moved to another window.

**There can be several groups at once**, numbered from 1: what is typed in a
tab of one group reaches that group only, and a tab is in one group at most.
Most of the time there is one, and nothing below shows a number. With two or
more, the button and the arrow's list are about **one group: that of the tab on
screen**. For a tab in none it is the group that tab left last, so that off and
on again is a pause while the tabs left keep two panes between them (when they
do not, the group ends). Else it is the lowest-numbered group that is on; the
button then reads **Broadcast in group 1**. With no group on, it is the group
the tab left last, which the button starts again. The list stays about the group
it opened on, whatever is ticked in it.

**A press never puts a tab in a group other than the one it was last in**, so
that off and on again cannot land its typing in another group: the button opens
its list instead, about the group that is on, with this tab to tick, or to
start its own group again beside it (below). A tab that was in no group yet
joins at one press.

- **Broadcast** in the tab bar puts the tab on screen in that group, or takes it
  out of its own. With no group on, it starts one where the second pane is
  plain: between the panes of the tab when it is split, between the two tabs
  when two are open. With more tabs open it starts nothing: it opens the arrow's
  list with this tab ticked, for you to tick the others. It is greyed out until
  there is another pane anywhere to reach.
- The **arrow beside it** lists the open tabs, each under the name its tab has,
  the one on screen marked. Tick the tabs that make the group; the list stays
  open meanwhile. The group starts once two panes are ticked (two tabs, or one
  split tab): until then the list is headed **Tick the tabs: two panes or
  more**, and a single tick waits there, changing nothing (a tab of another
  group goes on in it), and is forgotten when the list closes. Unticked down to
  one pane, the group ends, and the tab left stays ticked in the list, waiting.
  With several groups the list is headed by its group's number, a tab of another
  group says which, and ticking it moves it over once the group is on. **Broadcast
  in all tabs** puts every tab in this group, and **Stop broadcasting in this
  group** ends this group only.
  **Start another group with this tab**, there while a group is on and the tab
  on screen is in none, turns the list to a group beside those: the one that tab
  was last in when it has ended, else a new one, this tab ticked and the others
  to tick. A split tab starts that group at once, between its own panes.
- **New broadcast group…**, in the menu of the arrow beside the tab bar's **+**, at the
  end of the arrow's list and in the command palette (`Mod+Shift+B`), opens the connection
  picker with a box to tick on each row (a click or `Enter` ticks; port forwards
  are left out; a tick stays while a search hides its row). **Broadcast**,
  once two or more are ticked, opens them **side by side in one
  tab**, tiled (one row up to three, two rows past that), and makes that tab a
  new group, beside the groups there are: every host you type to is on screen,
  and the tabs already broadcasting go on as before, among themselves. A tab
  holds 8 panes at most, so a new group is 8 hosts at most: with more ticked,
  the line beside the button reads **8 at most side by side** until some are unticked. The panes
  are there at once and each receives from the moment its shell is up, so wait
  for the count on the button before typing. Not in a detached window, which opens no
  connections.
- **Add saved connections to this group…**, in the arrow's list while the tab on
  screen is in a group, opens the same picker: **Add**, from one tick,
  opens each in a tab that joins that group.
- A tab's right-click menu has **Broadcast in this tab** (or **Stop broadcasting
  in this tab**), **Broadcast in all tabs**, **Broadcast to tag** each tag
  of that tab's connections, and **Stop broadcasting in all tabs**, which ends
  every group. **Broadcast in this tab** does what the button would, and names
  the group when there are several; it is left out where the button would open
  its list instead. All
  tabs makes one group of every tab. A tag makes a group of exactly its tabs:
  the group of the tab clicked when it is in one, else a new group, and the
  other groups stay, less the tabs that moved. A tag picks a tab only when every
  pane in it carries the tag, so a split tab with an untagged pane stays out. A
  tag is matched ignoring case, on the connection as it is saved now. An item
  that would broadcast in one pane alone is left out: a tag whose tabs hold
  one pane between them, all tabs with a single pane open.

**Which tabs are in a group shows** on each of them: a red frame around its
panes, a red icon on its tab, and "broadcasting input" in its name for a screen
reader. A tab without them is outside: what you type there stays there, and it
receives nothing. While the tab on screen is in a group, the button says how
many panes of that whole group are receiving, as in **Typing in 3 of 4 panes**.
Hovering or focusing it explains it. With two or more groups, the group's
number stands beside the icon on each tab and in its name ("broadcasting input,
group 2"), and the button reads **Group 2: 3 of 4 panes**. A group
keeps its number while it is on (**Broadcast in all tabs** makes them group
1), and gets it back when a tab that was in it starts it again; any other new
group takes the lowest number that no group has and no tab was last in.

**Which panes receive:** those showing a live shell. A pane that is connecting,
answering a login prompt, reconnecting, stopped, failed, or whose shell ended
receives nothing, and typing in one of those mirrors nothing. A pane that comes
back receives only what is typed from then on: nothing is queued for it.

**A new pane never joins.** Splitting a tab takes it out of its group, and so
does a split tab left with one pane (the other closed, or moved to another
window), so you put it back knowing what it reaches.
The other tabs of the group stay in it, unless one pane is all that is left of it.
A new tab starts outside the group.

**What is mirrored:** keys and pastes, a paste [cleaned](#copy-and-paste) first.

**What is not:**

- Mouse reports, focus changes and answers to a program's queries (cursor
  position, device attributes, colors). These describe one pane, and would land
  on the other's prompt as garbage. Reports in the classic encoding (a program that
  did not ask for SGR mouse mode) are raw bytes, not text: xterm.js gives them apart
  (`onBinary`), and they go to the session byte for byte (`ssh_write` with
  `binary`), past every extension.
- `F3` with a modifier, whose sequence cannot be told apart from a cursor position
  report.
- Anything sent to a session without typing it: a snippet from the palette goes
  through `writeToSession`, which runs no input hooks, and stays in its own pane.
  Paste it, or type it, to send it to the group.

**A paste runs nothing in the other panes.** When the program in the pane you paste
into has asked for bracketed paste, the text waits there for your Enter, so it has
to wait in every other pane of the group too:

- A pane whose program also asked for it gets the paste as it is.
- Any other pane gets the text alone if that is one line with no tab, under the
  rules for [pasting a snippet](snippets.md).
- With several lines or a tab, it gets nothing, since each line break there would
  press Enter. On the tab you pasted in, the tab bar says **Paste not sent to**
  those panes until the next paste in the group, or until a group changes.

A pane that has not asked for bracketed paste takes a paste as typed, line breaks
included, and so do the other panes of the group.

## Highlighted words

Settings › Terminal › **Highlighted words** colors words and phrases wherever
they appear in terminal output: `error`, `denied`, `permission denied`, a host
name. Type one, pick a color (red, yellow, green, blue, magenta or cyan, taken
from the terminal's color scheme) and press **Add** or Enter. Each word's color
can be changed in the list, and **×** removes it. A change applies to open
terminals at once.

**The list starts with log levels and failure words**: `error`, `fatal`,
`critical`, `panic`, `failed`, `failure`, `denied` and `refused` in red,
`warning` and `warn` in yellow. `info`, `debug` and `trace` are left out: they are
on nearly every line of a verbose log, and `info` is also a folder name. Remove
any you do not want; an emptied list stays empty. **Defaults**,
under the list and greyed out when none is missing, adds those back and keeps your own. The
list is `src/lib/defaultHighlightRules.json`, which `models.rs` reads too. A
program that colors its own output (journalctl, docker logs) loses its color
on these words to the highlight.

**Color timestamps** (on by default) colors dates and times in blue:
`2026-12-07T10:15:00.123Z`, `2026-12-07 10:15:00+01:00`, `2026-12-07`, syslog's
`Dec  7 10:15:00`, and a bare `10:15:00`. These are fixed patterns written in the
app, not ones you type. A time with another `:` next to it, as at either end of
a MAC or IPv6 address (`00:1a:2b:12:34:56`, `fe80::12:34:56`), is not one, and an
offset after a space (`10:15:00 +01:00`) is left out. A duration such as
`00:05:12` looks like a time and is colored too.

- **Whole words, ignoring case.** `error` colors `Error:` and `ERROR`, not
  `errors` or `terror`. A letter, digit or `_` on either side means it is part
  of a longer word.
- **Plain text only**, no regular expressions: one that backtracks without end
  could freeze a terminal on a single line of output. `.` or `*` in a word mean
  themselves.
- **When two words overlap** at the same place, the one higher in the list wins.
- **Only the screen changes.** What is sent to the server, copied, and written to
  session logs is the text as it came.
- The form refuses an empty word, one longer than 64 characters, one already in
  the list (in any case), and more than 50 words, under the field before saving;
  `save_settings` refuses the same (`check_highlight_rules` in `models.rs`). A
  hand-edited `data.json` loads without the words it would refuse; the others stay.
- The rules are the same for every connection; there are none of its own.

How it works: `keywordHighlight.ts` adds an xterm decoration over each match,
which sets the color of those cells. It looks only at the rows xterm draws,
when it draws them: a flood of output costs one pass over the screen per frame,
and a row whose highlights are already in place is not searched again until its
text changes. Highlights are kept for the rows on screen only, since xterm does
work for every kept line marker on each line of a flood; a row scrolled back to
is searched again. Output that passes more than two screens between two frames
is not colored as it goes by, only what it leaves on screen once it slows, and the colors already on
screen go with it, so output in large bursts blinks between colored and plain. Scrolled back, what you
read keeps its colors. A combining accent counts as part of a word. A word that
wrapping splits over two rows is not found. A full-screen program (`vim`, `tmux`) runs on
the other screen buffer, and switching drops the highlights of the one left.

## The last command

SSIX follows your commands from what the terminal shows. Nothing is set up on the server,
and nothing extra is sent to it.

- **Copy last output** (`Mod+Shift+L`, a tab's right-click menu, or `Mod+K`) copies what the
  last command printed, without its prompt. **Copy last command** (the menu or `Mod+K`)
  copies the command itself. The message says which command it was.
- **A command of 10 seconds or more that ends while its terminal is not on screen**, because
  another tab or another view is, colors its tab, the **Terminals** button and its connection's
  row, each with a check, until you look at the terminal.
- **Settings › Terminal › When a command ends** picks the color, and a sound, off by default.
  Several that end together make one sound, and so does one that ends again before you looked.

How it tells: what is left of the cursor when you start typing is the prompt. The command
starts at Enter, and has ended once the cursor is back behind that prompt, or one like it in
another folder. This is a guess, so when something does not add up it copies nothing and says why.
Above all, a second line entered before the prompt was back can be an answer, the rest of the
command or another command, so nothing is copied then. Only a password, which does not show, is
told apart.

| Case | Copying | The mark |
|---|---|---|
| Inside `tmux`, `screen` or a full-screen program | Nothing is followed: they draw a screen of their own. The program itself counts as one command | When the program ends |
| You answered a question in sight (`y`), typed the next command early, or entered several lines (a `for` loop, a `\` at the end, a paste without brackets) | Nothing; the next command is followed again | Yes |
| The prompt changes in a way SSIX does not know (`sudo -i`, `ssh` to another server) | That command counts as still running; the next one is followed again | No, for that command |
| The output has no line break at its end | Copied in zsh and fish. Elsewhere only when it ends in a sign, such as the `}` or `]` of JSON, before a prompt of 6 characters or more: `foo` could be the start of a new prompt | Yes, with such a prompt |
| A program with a prompt of words and `>` (`mysql>`, `sftp>`, `>>>`, a router's) | It counts as one command, until it ends: what you type in it is not followed | When the program ends |
| The prompt got longer at its start (`web:~$` to `db-web:~$`, `$` to `box$`) | Nothing, until you press Enter on an empty line. `(venv)` and other names in parentheses are followed at once | Yes, if the old prompt has 6 characters or more |
| What shows is not what you typed: an abbreviation or `!!` the shell filled in (a `!` in single quotes, as in `awk '!seen[$0]++'`, is left alone and copied; tcsh fills that one in too, so there the copy can differ from what ran) | Nothing | Yes |
| The screen was cleared, or the output is longer than the scrollback (10 000 lines) | Its start is gone: nothing. **Save output…** has what is left | Yes |
| A command longer than the window is wide, in zsh and ash | Nothing: they draw its rows as lines apart | Yes |
| The prompt has two lines | The first is copied with the output | Yes |
| The terminal moved to another window while the command ran | It is not followed there; the next one is | No |

The 10 seconds count from your last Enter: in `sudo`, from the password.

A connection that drops ends what was running without a mark.

## Suggested commands

While you type a command, the rest of the newest one that starts the same way shows in grey
behind the cursor: one you typed on this connection, else on another one, else a snippet
without variables. **Right arrow** takes it. Nothing else does: the grey text is drawn over the
terminal, never sent, and Enter runs only what you typed.

Nothing is suggested when SSIX is not sure of the line:

- while a command runs, inside `tmux`, `screen` or a full-screen program;
- when the shell writes behind the cursor itself (fish, zsh-autosuggestions);
- after Tab, an arrow or another key that edits the line, until the next one. Backspace and
  Ctrl+U are followed;
- while what you type does not show, or its echo is still on its way;
- in a pane that gets its keys from [Broadcast input](#broadcast-input).

**What is remembered.** The last 2,000 commands you entered, each once per connection, in
`typed-commands.json` in SSIX's data folder. Only your user can read it, and it stays out of
backups and Git Sync. It is **not encrypted**.

| | Remembered |
|---|---|
| A command that ended, as [The last command](#the-last-command) tells | Yes |
| A password a program asks for, which does not show | Never |
| A command that starts with a space | Never |
| What SSIX types itself: a login command, a snippet, a command from the Run panel | Never, since a snippet's values can be secret |
| A password typed **inside** a command (`mysql -pSECRET`) | **Yes**: start the line with a space |
| What you type in a program whose prompt looks like a shell's (`db=#` in `psql`) | Yes, as a shell's |
| A command that Tab completed | Yes, for that connection only, since a server wrote part of it. Not suggested while broadcasting. Not kept where the prompt is not the one the terminal started with: on a server you went on to (`ssh`, unless its prompt looks the same), in a `(venv)`, or after a move to another window |
| A command brought back from the shell's own history (Up, Ctrl+R), or where the shell put the value of a `$TOKEN` or `!!` on the line | No: it can hold what is kept out above |
| A command still running when you press **Clear…**, or entered while this is off | Never |
| One of several lines, of more than 1,000 characters, or that SSIX is unsure of | No |

**Settings › Terminal › Suggest commands** turns this off, and stops remembering too. **Clear…**
beside it (or **Clear typed commands…** in `Mod+K`) forgets them all. The shells' own histories,
on the servers, are never read nor changed.

`commandSuggest.ts` draws it, `typedLine` in `src/lib/commandWatch.ts` reads the line,
`src/services/commandSuggestions.ts` picks the command and `commands/typed_commands.rs` keeps them.

## Shell integration

A shell set up for it tells the terminal its folder and where each prompt and
command starts and ends, through escape sequences it prints with its prompt
(OSC 7 for the folder, OSC 133 for the marks). SSIX reads them, and never writes
to the server's files: add the line for your shell at the end of `~/.bashrc` or
`~/.zshrc` on the server.

bash (4.4 or later):

```bash
PS0='\e]133;C\a'; PROMPT_COMMAND='printf "\e]133;D;%s\a\e]7;file://%s%s\a" "$?" "$HOSTNAME" "$PWD"'; PS1="\[\e]133;A\a\]$PS1\[\e]133;B\a\]"
```

zsh:

```zsh
precmd() { printf '\e]133;D;%s\a\e]7;file://%s%s\a' "$?" "$HOST" "$PWD" }; preexec() { printf '\e]133;C\a' }; PS1=$'%{\e]133;A\a%}'"$PS1"$'%{\e]133;B\a%}'
```

Each replaces what the shell had in `PROMPT_COMMAND`, or in `precmd` and
`preexec`; merge them by hand if you use those already. Fedora's and Ubuntu's
`vte.sh` reports the folder only in a local VTE terminal, not over SSH, so the
line is needed there too.

**Inside tmux none of this works**, the **tmux** login command
included: tmux does not pass these sequences on, so a shell in tmux reports
nothing.

With it:

- **Browse files** in a tab's right-click menu opens the Files view at the
  shell's folder rather than where the connection starts. On a split with the
  same server twice, it is the first pane's folder. A shell that reported nothing,
  or whose last report came from another host (`ssh` to another server from it),
  opens where the connection starts. The folder is read as a `file://` URL: a
  `%` followed by two hex digits is a character written in `%XX`, so a folder
  really named `a%20b` opens as `a b` (and fails). A name with a `%` that is not
  followed by two hex digits is taken whole, as sent.
- **`Mod+Shift+Up` and `Mod+Shift+Down`** scroll the terminal to the prompt above
  or below the top of the screen; past the last one, back to the bottom. They act
  on the focused terminal and do not reach the shell. With no prompt marked yet,
  or a full-screen program up (`vim`), they go to the program as before. The last
  200 prompts are kept.
- **The end of a long command is known for sure**, whatever the prompt looks like, where
  [the last command](#the-last-command) is a guess: it marks the same places.

Without the setup none of this shows, and nothing else changes.

The other way, **Terminal** in the Files view opens a new terminal tab on
the server being browsed, at the folder on screen. It works on any shell: SSIX
types `cd` to that folder before the connection's login command, as for the
connection's own remote path. A reconnect or a retry goes back to that folder; if the folder is gone by then,
the `cd` fails and the login command is not run, as with a connection's own remote
path. A login command that joins a running tmux session lands in that session's
folder instead. A folder whose name holds a line break or another control
character cannot be opened this way: the button is off, and the header says why. Spaces at the
ends of a folder name are dropped, as for the connection's own remote path.

## A terminal's look

**Look**, at the top of Settings › Terminal, sets the font, the font size and the color
scheme of every terminal, with a preview (`terminal_font_family`, `terminal_font_size`,
`terminal_color_scheme`). Left as they are, terminals use the app's font and size and follow
its theme. The connection form's **Terminal** section sets the same three for one connection.

Each is taken from the connection first, then from Settings › Terminal, then from the app.
When the app uses the **System** font, a terminal that would follow it uses MesloLGS: the
letters of a terminal must all have one width.

Without a scheme, a terminal follows the app theme: Tokyo Night's
colors when dark, Tokyo Night Day's when light, on the app's own background, so
a pane and its header are one surface.

Schemes: Tokyo Night, Tokyo Night Day, Dracula, Nord, Solarized Dark, Solarized
Light, Gruvbox Dark, One Dark. Their foreground is at least 4.5:1 against their
background. Solarized Light uses base01 rather than base00 for that.

**MesloLGS Nerd Font comes with SSIX** (Regular and Bold, about 2.6 MB) and stands behind
every font: an icon or a letter the chosen one lacks is drawn from it, and a font
that is not installed is replaced by it. Its icons are one cell wide. The first
terminal measures itself again once the font has loaded.

**A change applies to open terminals at once**, with no reconnect. Colors change
right away. A font waits until the terminal is shown, because a hidden terminal
cannot measure one, and the terminal then refits and tells the server its new size.

**A stored scheme this build does not know**, say from a newer version or a synced
file, never gets in the way of a session: the connection still loads, and its
terminals use the app's colors. Only saving refuses it, and the form says why
beside the field. Pick another scheme to save. The list is in two places,
`TERMINAL_PALETTES` (`src/lib/terminalTheme.ts`) and `TERMINAL_COLOR_SCHEMES`
(`src-tauri/src/commands/connections.rs`); `src/test/terminalTheme.test.ts` fails
if they differ.

## What lives outside the extensions

Extensions see a terminal once it exists, and cannot change how it is mounted.
So `Terminal.tsx` itself holds what depends on visibility: fitting, focus, refusing
keys off screen, a new WebGL renderer after a lost one, marking the pane of an ended shell, and
applying the look. It also acts on the clipboard keys, which `clipboardKeyAction` chooses, and calls the `onKey` hook, which is how `terminalSearch` keeps its shortcut
from xterm: xterm handles a key before the window's shortcut listener sees it.

Copying a selection outside a terminal, and keeping the browser's own menu away from
a right-click (with a Copy menu of its own for text selected outside a terminal), are
app hooks (`useCopyOnSelect`, `useNoBrowserMenu`), since they reach beyond one terminal. The terminal's menu is `TerminalMenu.tsx`.
