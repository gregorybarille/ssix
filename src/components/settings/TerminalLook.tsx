import { TerminalLookFields } from "@/components/common/TerminalLookFields";
import { terminalAppearance } from "@/lib/terminalTheme";
import { SectionHeading } from "../ui/field-help";
import type { SettingsSectionProps } from "./section";

const UNSET = { font: "Same as the app", scheme: "Follow the app theme" };

/** How every terminal looks, unless its connection says otherwise; see `docs/terminal-ux.md`. */
export function TerminalLook({ form, applySettings }: SettingsSectionProps) {
  return (
    <div
      className="space-y-4"
      role="group"
      aria-labelledby="settings-terminal-look-heading"
      aria-describedby="settings-terminal-look-help"
    >
      <SectionHeading
        id="settings-terminal-look-heading"
        title="Look"
        helpId="settings-terminal-look-help"
        help="For every terminal, the open ones too. A connection can have a look of its own, in its form. When the app uses the System font, terminals left the same as the app use MesloLGS: they need letters of one width."
      />
      <TerminalLookFields
        look={{
          font_family: form.terminal_font_family,
          font_size: form.terminal_font_size,
          color_scheme: form.terminal_color_scheme,
        }}
        unset={UNSET}
        ids="settings_terminal"
        testIds="settings-terminal"
        onChange={(partial) =>
          applySettings(
            Object.fromEntries(Object.entries(partial).map(([key, value]) => [`terminal_${key}`, value])),
          )
        }
      />
      <TerminalPreview form={form} />
    </div>
  );
}

/** A few lines as a terminal would draw them, a prompt's icon included. */
function TerminalPreview({ form }: { form: SettingsSectionProps["form"] }) {
  const { fontFamily, fontSize, theme } = terminalAppearance(undefined, form);
  return (
    <div
      role="img"
      aria-label="Preview of a terminal"
      data-testid="settings-terminal-preview"
      className="overflow-hidden whitespace-pre rounded-md border p-3 leading-snug"
      style={{ fontFamily, fontSize, color: theme.foreground, backgroundColor: theme.background }}
    >
      <div>
        <b style={{ color: theme.green }}>deploy@web-01</b>:<b style={{ color: theme.blue }}>~/app</b>{" "}
        <span style={{ color: theme.magenta }}>{""} main</span> $ ls
      </div>
      <div>
        <span style={{ color: theme.blue }}>src</span>{"  "}
        <span style={{ color: theme.cyan }}>current</span>{"  "}
        <span style={{ color: theme.green }}>deploy.sh</span>{"  "}README.md
      </div>
      <div>
        <span style={{ color: theme.yellow }}>warning</span> disk 81% full
      </div>
      <div>
        <span style={{ color: theme.red }}>error</span> port 8080 in use 0O 1lI
        <span style={{ backgroundColor: theme.cursor }}> </span>
      </div>
    </div>
  );
}
