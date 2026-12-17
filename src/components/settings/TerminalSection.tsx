import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import type { SettingsSectionProps } from "./section";
import { FieldLabel } from "../ui/field-help";
import { playDoneSound } from "@/lib/doneSound";
import { ColorSwatches } from "../ui/color-swatches";
import { Separator } from "../ui/separator";
import { TerminalLook } from "./TerminalLook";
import { HighlightRules } from "./HighlightRules";

/** Terminal behaviour. The terminal-ux stream (roadmap) adds its options here. */
export function TerminalSection(props: SettingsSectionProps) {
  const { form, applySettings } = props;
  const typedCommands = useTypedCommandsStore((s) => s.commands.length > 0);
  return (
    <>
      <TerminalLook {...props} />
      <Separator />
      <div
        className="space-y-4"
        role="group"
        aria-labelledby="settings-terminal-heading"
      >
        <h3 id="settings-terminal-heading" className="text-sm font-medium">Behavior</h3>
        {/*
          P1#1: classic xterm "selecting copies to clipboard" behavior is
          opt-in (default off). Defaulting it ON would silently overwrite
          the user's clipboard the moment they highlight text — a real
          privacy/UX foot-gun on macOS where the convention is explicit
          Cmd+C. The copy keys copy the active selection regardless of this
          setting. It covers the whole app, here because it began with the
          terminal and that is still where it is used most.
        */}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <FieldLabel
              htmlFor="auto-copy-selection"
              className="cursor-pointer"
              helpId="auto-copy-selection-description"
              help="When on, selecting text anywhere in the app, terminals included, copies it immediately. Text in fields you can type in is never copied this way. Off by default — Cmd+C on macOS, or Ctrl+Shift+C in a terminal elsewhere, still copies."
            >
              Copy selection to clipboard automatically
            </FieldLabel>
          </div>
          <Switch
            id="auto-copy-selection"
            checked={form.auto_copy_selection}
            onCheckedChange={(v) => applySettings({ auto_copy_selection: v })}
            aria-describedby="auto-copy-selection-description"
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <FieldLabel
            htmlFor="lint-shell-code"
            className="cursor-pointer"
            helpId="lint-shell-code-description"
            help="Points out mistakes in shell, Python and PowerShell code while you write it: a quote never closed, a path that breaks on a space. It runs on this computer, sends nothing, and never stops you from saving."
          >
            Check snippets
          </FieldLabel>
          <Switch
            id="lint-shell-code"
            checked={form.lint_shell_code}
            onCheckedChange={(v) => applySettings({ lint_shell_code: v })}
            aria-describedby="lint-shell-code-description"
            data-testid="settings-lint-shell-code"
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <FieldLabel
            htmlFor="suggest-commands"
            className="cursor-pointer"
            helpId="suggest-commands-description"
            help="Shows the rest of a command you typed before in grey behind the cursor: Right arrow takes it. SSIX remembers up to 2,000 commands, unencrypted, on this computer only. A command that starts with a space is not remembered, nor is a password a program asks for; one typed inside a command is. Off also stops remembering."
          >
            Suggest commands
          </FieldLabel>
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Clear typed commands…"
              title="Forget the commands remembered"
              disabled={!typedCommands}
              onClick={() => useTypedCommandsStore.setState({ clearing: true })}
              data-testid="settings-typed-commands-clear"
            >
              Clear…
            </Button>
            <Switch
              id="suggest-commands"
              checked={form.suggest_commands}
              onCheckedChange={(v) => applySettings({ suggest_commands: v })}
              aria-describedby="suggest-commands-description"
              data-testid="settings-suggest-commands"
            />
          </div>
        </div>
        <HighlightRules {...props} />
      </div>
      <Separator />
      <div className="space-y-4" role="group" aria-labelledby="settings-command-done-heading">
        <h3 id="settings-command-done-heading" className="text-sm font-medium">When a command ends</h3>
        <div className="space-y-2">
          <FieldLabel
            id="command-done-color-label"
            helpId="command-done-color-description"
            help="A command of 10 seconds or more that ends while its terminal is not on screen colors its tab, the Terminals button and its connection, until you look at the terminal. SSIX tells from the prompt coming back, so not inside tmux."
          >
            Color until seen
          </FieldLabel>
          <ColorSwatches
            value={form.command_done_color}
            onChange={(color) => color && applySettings({ command_done_color: color })}
            aria-labelledby="command-done-color-label"
            noneLabel={null}
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <FieldLabel
            htmlFor="command-done-sound"
            className="cursor-pointer"
            helpId="command-done-sound-description"
            help="Two short notes when that happens. Turning this on plays them."
          >
            Play a sound
          </FieldLabel>
          <Switch
            id="command-done-sound"
            checked={form.command_done_sound}
            onCheckedChange={(v) => {
              applySettings({ command_done_sound: v });
              if (v) playDoneSound();
            }}
            aria-describedby="command-done-sound-description"
            data-testid="settings-command-done-sound"
          />
        </div>
      </div>
    </>
  );
}
