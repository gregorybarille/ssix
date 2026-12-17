import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShellLint } from "@/components/common/ShellLint";
import { checkedLanguage } from "@/lib/scripts";
import { maskVariables, snippetVariables } from "@/services/snippets";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useToastStore } from "@/store/useToastStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ invoke }));
const open = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-shell", () => ({ open }));

const finding = { line: 1, start: 3, end: 8, code: "S001", error: false, message: "quote `it`" };
const view = (source: string, shell: string | null = "bash") => (
  <>
    <textarea id="code" defaultValue="cp $file /tmp" />
    <ShellLint source={source} shell={shell} fieldId="code" />
  </>
);
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset().mockResolvedValue([finding]);
  const { settings } = useSettingsStore.getState();
  useSettingsStore.setState({ settings: { ...settings, lint_shell_code: true } });
  return () => vi.useRealTimers();
});

describe("the check under a code field", () => {
  it("waits for the typing to stop, then says what it found and goes there", async () => {
    const { rerender } = render(view("cp"));
    await act(() => vi.advanceTimersByTimeAsync(300));
    rerender(view("cp $file /tmp"));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(invoke).not.toHaveBeenCalled();
    await wait();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("lint_shell", { source: "cp $file /tmp", shell: "bash" });
    const row = screen.getByTestId("shell-lint-finding");
    expect(row).toHaveTextContent("Line 1: quote it");
    fireEvent.click(row);
    const field = document.getElementById("code") as HTMLTextAreaElement;
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 8]);
  });

  it("opens the page about a rule, and has none for a syntax error", async () => {
    invoke.mockResolvedValue([finding, { ...finding, code: "syntax", error: true }]);
    render(view("cp $file /tmp"));
    await wait();
    expect(screen.getAllByTestId("shell-lint-finding")).toHaveLength(2);
    vi.useRealTimers();
    open.mockReset().mockRejectedValue(new Error("no browser"));
    useToastStore.setState({ toast: null });
    fireEvent.click(screen.getByRole("button", { name: "About rule S001, in the browser" }));
    await waitFor(() =>
      expect(useToastStore.getState().toast).toMatchObject({ kind: "error", message: "no browser" }),
    );
    expect(open).toHaveBeenCalledExactlyOnceWith("https://ewhauser.github.io/shuck/docs/rules/S001/");
    expect(document.getElementById("code")).not.toHaveFocus();
    expect(screen.getAllByTestId("shell-lint-rule")).toHaveLength(1);
  });

  it("drops an answer about code that changed since", async () => {
    let answer = (_: unknown) => {};
    invoke.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValueOnce([]);
    const { rerender } = render(view("cp $file /tmp"));
    await wait();
    rerender(view("cp file /tmp"));
    await wait();
    await act(async () => answer([finding]));
    expect(screen.queryByTestId("shell-lint-finding")).toBeNull();
  });

  it("says when it could not check, and nothing else breaks", async () => {
    invoke.mockRejectedValue({ code: "other", message: "The check took too long" });
    render(view("cp"));
    await wait();
    expect(screen.getByRole("status")).toHaveTextContent("This code could not be checked.");
  });

  it("checks nothing when turned off, for another language, or with nothing typed", async () => {
    const { rerender } = render(view("import os", null));
    await wait();
    rerender(view("  "));
    await wait();
    const { settings } = useSettingsStore.getState();
    act(() => useSettingsStore.setState({ settings: { ...settings, lint_shell_code: false } }));
    rerender(view("cp $file"));
    await wait();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("what is sent to it", () => {
  it.each([
    ["sh -s", "sh"],
    ["", "sh"],
    ["bash -s", "bash"],
    ["sudo /usr/bin/zsh -s", "zsh"],
    ["/usr/bin/env bash", "bash"],
    ["python3 -", "python"],
    ["sudo /usr/bin/env python3.12 -u -", "python"],
    ["python2 -", null],
    ["python -", null],
    ["pwsh -Command -", "powershell"],
    ["perl", null],
    ["fish", null],
  ])("reads %j as %j", (interpreter, shell) => expect(checkedLanguage("posix", interpreter)).toBe(shell));

  it("has PowerShell alone on Windows", () => expect(checkedLanguage("windows", "pwsh")).toBe("powershell"));

  it("masks the variables without moving anything", () => {
    const command = "tail -f /var/{{ service }}.log \\{{end}} \\\\{{é_1}} {{.Names}}";
    const masked = maskVariables(command);
    expect(masked).toBe("tail -f /var/vvvvvvvvvvvvv.log \\{{end}} \\\\vvvvvvv {{.Names}}");
    expect(masked).toHaveLength(command.length);
    expect(snippetVariables(masked)).toEqual([]);
  });
});
