# Snippets

A snippet is a saved command. Paste it into a terminal, where it waits for your
Enter, or run it on one host or many.

The **Snippets** view is where you keep them, as Credentials is for logins: a
list or tiles, with a search of names, commands and tags, and a tag filter.
**+ Snippet** adds one; a double-click, Enter or **Edit…** in its menu (`⋯`, a
right-click or Shift+F10) opens it in the side panel, and **Delete…** (or `Delete`,
`Cmd+Backspace` on macOS, on the row in focus) removes it after asking. The menu also has
**Run…**, which opens the Run panel with the snippet chosen, and **Paste into terminal**,
which pastes it into the terminal last used (left out with no terminal open; it ends in
`…` when the snippet has variables, which are asked first). A snippet with an
interpreter is only run.

You use them from elsewhere:

| To | Do |
|---|---|
| Run one | **Run…** in its menu in Snippets, or in the menu of a connection, a tag, a folder or a selection, then pick it |
| Paste one | `Mod+Shift+S` in the terminal you are in, **Paste into terminal** in its menu in Snippets, or **Run…** and **Terminal, I press Enter** for a new one |
| Either | `Mod+K`, then type its name: pasted in the terminal last used, or the Run panel with none open |

## What it runs with

**Runs with** says what reads the snippet. It is chosen when you create it.

| | The host's shell | An interpreter |
|---|---|---|
| For | A command you could type | Longer code: `sh`, `bash`, `python3`, PowerShell |
| Paste, or run in a terminal | Yes | No: it shows its results |
| [Variables](#variables) | Yes | No |
| Size | 64 KiB | 256 KiB |

One with an interpreter shows it beside its name. Until 2.1 these were Scripts;
how each interpreter starts is under
[Snippets with an interpreter](features.md#snippets-with-an-interpreter).

## Running

**Run…** opens the **Run panel** beside the list you are on, with the hosts you asked
for ticked, on a command to type. Its first list picks a snippet instead.

While you type, up to 8 commands from the [history](#run-history) and snippets that hold
what you typed are listed under the field. Click one, or reach it with the arrows and press
Enter, to fill it in. Nothing runs until you press **Run**. Deleting a run, or **Clear…** in
the history, takes its command off the list. Not listed: a snippet with variables, which the
first list picks, and a past command of several lines or of 200 characters or more.

- Port forwards have no shell, so they are not listed. **All**,
  **Tag…** and **Folder…** tick many hosts at once, beside those ticked.
- **Runs on** says how the host reads the command: `sh`, or PowerShell for
  Windows.
- **Run in** says where the output goes:

| | Terminal | Results |
|---|---|---|
| What it does | Opens a tab per host and types the command there | Runs it without a terminal and shows each host's output and exit code |
| Good for | Commands that ask something, or go on (`top`, `sudo`, `tail -f`) | Comparing several hosts |
| Chosen for you with | One host | Several hosts, or an interpreter |
| Afterwards | The terminal stays open, to read and go on | The panel scrolls to the results as the run starts; they stay until the next run, then in the [history](#run-history) |
| Login | That of a terminal already open to the connection, else a new one | The same ([one login per server](session-resilience.md#one-login-per-server)) |

- **Terminal, I press Enter** opens a terminal and types the command there without
  running it, to check or finish first. It is for one host and one line: a new shell runs
  each line as it comes. For several lines, connect, then paste with `Mod+Shift+S`. With a
  Login Command that asks something (`sudo su -` and its password), the text can land in that
  question: use `Mod+Shift+S` there too. It is not kept in the history, since SSIX did not run it.
- **Close the terminal if it succeeds** (off by default, kept until SSIX closes)
  types `command && exit`, so the tab closes when the command ends well. One that
  fails always stays open. It is greyed out for several lines, for Windows, and
  for a command that ends in `&`, `|`, `;` or `\`, or has a `#` comment, which would
  take the `&& exit` as part of it.
- A terminal's command is typed once, when its shell is there: after a failed
  login, **Retry** still runs it; after a reconnect it does not run again. If the
  connection drops just as the shell opens, before the command could be typed, a
  message says it was not sent.
- A command with a tab shows its results only: a shell reads a typed tab as a
  request to complete.

How results work (32 hosts at once, the 10 minutes, Cancel) is under
[Snippets with an interpreter](features.md#snippets-with-an-interpreter).

### A command you do not want to keep

The panel opens on a command to type, so nothing has to be saved first. **Run…** in
`Mod+K` opens it with no host ticked.

**Save…** under the command keeps it as a snippet: only a name is asked, and the
panel stays. After a run in a terminal, which closes the panel, the message at
the bottom offers **Save…** again. The text typed stays in the field until SSIX
closes.

## Run history

**History** in the Run panel, or **Run history** in `Mod+K`, lists the last runs of commands
and snippets, newest first, with when, where and how each went. A click shows what ran and
what each host printed.

A run's page has three buttons, and a run's row the same three in its menu (right-click,
Shift+F10 or the Menu key), in the same words:

- **Run…** (**Run again…**) opens the Run panel on the same command and hosts; nothing runs until you press
  **Run** there. Hosts that were deleted are left out. A snippet runs as it is saved now, not as
  it was then, and one that was deleted cannot run from here. A command you typed there and did
  not run is replaced only after asking.
- **Save…** (**Save as snippet…**) keeps a command as a snippet, a deleted one included. Not one with an interpreter.
- **Delete…** removes one run (`Delete` on a row in focus asks too), **Clear…** all of them.
  Deleting a snippet keeps its runs.

| | |
|---|---|
| Kept | The last 100 runs, 50 MB in all: the oldest go first |
| Output | The first 256 KB per host: 128 KB of what it printed and 128 KB of its errors. Less each when a run has more than 12 MB in all, as on 50 hosts that print a lot |
| A run in a terminal | Listed without its output. To copy that, see [the last command](terminal-ux.md#the-last-command) |
| Commands you type in a terminal yourself | Not listed |
| Still going when SSIX closes | Not kept |
| Where | `run-history/` in SSIX's data folder, a file per run that only your user can read. Not in backups, not in Git Sync |

Values given to `{{variables}}` are not saved, but a command typed with a password in it is, and
so is a password that a command prints. The files are not encrypted: clear them when they hold one.

## Pasting

`Mod+Shift+S` (`Cmd` on macOS, `Ctrl` elsewhere) opens the palette in the side
panel, from any view and from inside a terminal. It lists the snippets for the
host's shell. Type to filter by name, command or tag (terms are
AND-matched), move with `↑`/`↓`/`Home`/`End`, press `↵` or click to paste, and
`Esc` to close. The palette names the connection it will paste into. In a
split that is the pane that last had focus, and clicking another pane changes it.

After a paste the keyboard goes to that terminal, so your next Enter runs the
command. An Enter still held down from choosing the snippet does not count: the
terminal ignores its repeats until you let go.

| Situation | What happens |
|---|---|
| No terminal is open, or every pane of the active tab failed | The palette says there is no live terminal. Nothing is sent and it stays open. |
| Terminals are open but you are on another view | The palette goes to the Terminals view first, so you see where the text lands. An editor with unsaved changes asks before leaving, as it does for any change of view, and the palette opens only if you leave. |
| The active pane shows a login prompt | The palette targets another pane of the tab if it has a live one, and otherwise asks you to answer the prompt first. A prompt takes questions, not text. |
| The active pane lost its connection, is still connecting, or its shell ended | The palette targets another pane of the tab if it has a live one, even if the other had the keyboard, and otherwise says why. The backend would discard the text, so nothing is sent and the palette stays open. |

## Line breaks and control characters

Sending a line break to a shell is the same as pressing Enter, so:

- **A newline is never added**, and blank lines around the command are dropped
  when pasting, so a saved `uptime\n` does not run itself. Spaces at the end of
  the command stay, so `kubectl logs ` waits for you to finish it.
- **Several lines go as a bracketed paste** when the program in the terminal has
  asked for one (`ESC [ ? 2004 h`): bash 5.1 or later, zsh and fish do at every
  prompt. The lines arrive between `ESC [ 200 ~` and `ESC [ 201 ~` and the shell
  keeps them as text until you press Enter.
- **Otherwise several lines are refused**, with an explanation, and nothing is
  sent. `sh`, `dash`, BusyBox `ash` and older bash do not ask for bracketed
  paste, and without it each line would run on arrival. SSIX does not join the
  lines, since that would change the command. Put it on one line (`a && b`).
- **A tab goes only in a bracketed paste, too.** Otherwise it is refused, with an
  explanation, and nothing is sent: the shell would take it as a request to
  complete, which can change the text or swallow what follows.
- **Control characters are removed** from what is pasted, other than tabs and
  line breaks. Otherwise a snippet containing `ESC [ 201 ~` could end the
  bracketed paste early and run the lines after it, and `Ctrl+C` or `Ctrl+D`
  would act on the shell.

SSIX only knows what the terminal has seen. A terminal keeps what it knows while
another tab or view is on screen, and while its tab is split or a split closes. A
program that asked for bracketed paste and then crashed leaves it on until
something turns it off.

## Variables

`{{name}}` in a command is a value to ask for before pasting. The palette shows
one field per variable and a preview of the result.

| Written | Result |
|---|---|
| `{{host}} {{host}}` | Asked once, replaced everywhere |
| `{{ host }}` | The same variable as `{{host}}` |
| `{{Host}}`, `{{host}}` | Two variables: names are case-sensitive |
| `{{hôte}}`, `{{log-file}}`, `{{_x1}}` | Variables: a name starts with a letter or `_`, then letters, digits, `_` or `-` |
| `{{name`, `name}}`, `{{name}` | Literal: an unclosed `{{` is plain text |
| `{{}}`, `{{ }}`, `{{a b}}`, `{{a.b}}`, `{{1a}}` | Literal: not a name |
| `{{.Names}}`, `{{json .}}` | Literal, so `docker --format` and Go templates paste as written |
| `{{a,b},c}` | Literal, so shell brace expansion pastes as written |
| `{{{name}}}` | The variable, inside literal braces: `{value}` |
| `\{{end}}` | Literal `{{end}}`, for a template word that looks like a name |
| `C:\Users\\{{user}}\Documents` | One backslash, then the variable: `C:\Users\ann\Documents` |
| `\\\{{end}}` | One backslash, then literal `{{end}}` |

Backslashes right in front of a variable pair up: `\\` pastes as one backslash,
and one left over keeps the braces literal. A single backslash therefore always
escapes, so write a Windows path as `C:\Users\\{{user}}`. The form lists the
variables it found, which shows whether a value will be asked for. Backslashes
anywhere else are plain text.

Every variable needs a value; a single space counts, for one you want to leave
out. Values go in exactly as typed, without shell quoting, and are not expanded
again, so a value containing `{{x}}` stays as it is.

## Git Sync

Git Sync exports snippets exactly as written (see
[Git Sync](git-sync.md)). The form says so: keep passwords and tokens out of a
snippet, and use a variable for them instead, whose value is never saved.

## Checking the code

While you write a snippet, SSIX checks its code and lists what looks
wrong under the field, with the line: a quote never closed, an `if` without its `fi`,
a `$path` that breaks on a space, a `cd` whose failure is ignored. A click on one goes to
that place. It only advises: you can always save.

- One for the host's shell is checked as bash, one with an interpreter as the language that names.
- Shells (`sh`, `dash`, `bash`, `ksh`, `mksh`, `zsh`): mistakes and risks, as above.
- Python 3, when the interpreter says so (`python3`): syntax errors only, not a misspelled name.
- PowerShell: quotes, parentheses, braces and comments left open or closed once too often. Where
  that cannot be told for sure, it says nothing.
- Others (`perl`, a plain `python`, which may be Python 2…) are not checked.
- `{{variables}}` count as a plain word.
- It runs on this computer and sends nothing. Code over 256 KB, or that takes over
  3 seconds to check, says "This code could not be checked."
- Turn it off with **Check snippets** in Settings › Terminal.

The checker for shells is [Shuck](https://crates.io/crates/shuck-linter), whose codes (`S001`) show at
the end of each line. A click on a code opens Shuck's page about that rule in your browser:
what it catches, why, and an example. A syntax error has no code.

## For developers

`src/services/snippets.ts` holds the variable grammar and `preparePaste`, which
decides what is sent. The paste goes through `writeToSession`, so terminal
extensions' `onData` hooks do not see it. The backend (`commands/snippets.rs`)
stores the command as written: names are trimmed and unique, commands limited
to 64 KiB, IDs generated server-side.

Snippets with an interpreter are stored apart, as the `scripts` of `data.json`
(`commands/scripts.rs`), so files, backups and repositories from before they were
one thing still read the same. `SavedSnippet` (`SnippetList.tsx`) puts the two
lists together, which is why **Runs with** cannot change afterwards.
