import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { RunArea } from "@/components/scripts/RunArea";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusIcon } from "@/components/ui/status-icon";
import type { ScriptRunStep } from "@/lib/scripts";
import type { Connection } from "@/types";

// One status icon per result card, one checkbox per host row.
vi.mock("@/components/ui/status-icon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/status-icon")>();
  return { ...actual, StatusIcon: vi.fn(actual.StatusIcon) };
});
vi.mock("@/components/ui/checkbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/checkbox")>();
  return { ...actual, Checkbox: vi.fn(actual.Checkbox) };
});

const N = 100;
const hosts = Array.from(
  { length: N },
  (_, i) => ({ id: `h${i}`, name: `host-${i}`, host: "x", port: 22, type: "direct", tags: [] }) as unknown as Connection,
);
const step = (i: number, status: ScriptRunStep["status"]): ScriptRunStep =>
  ({ connectionId: `h${i}`, connectionName: `host-${i}`, status }) as ScriptRunStep;

const props = {
  hosts,
  initialHosts: hosts.map((h) => h.id),
  defaultWhere: () => "results" as const,
  chosenWhere: null,
  onChooseWhere: () => {},
  terminal: false,
  terminalProblem: null,
  typingProblem: null,
  canClose: false,
  closeOnSuccess: false,
  onCloseOnSuccess: () => {},
  running: true,
  otherRunning: false,
  cancelling: false,
  ready: true,
  onRun: () => {},
  onCancel: () => {},
};

describe("RunArea renders", () => {
  it("redraws only the result card of the host that changed", () => {
    const steps = hosts.map((_, i) => step(i, "running"));
    const { rerender } = render(<RunArea {...props} steps={steps}>{null}</RunArea>);
    expect(screen.getAllByTestId("script-result").length).toBe(N);
    vi.mocked(StatusIcon).mockClear();
    vi.mocked(Checkbox).mockClear();
    const next = steps.map((s, i) => (i === 7 ? step(7, "success") : s));
    rerender(<RunArea {...props} steps={next}>{null}</RunArea>);
    expect(vi.mocked(StatusIcon).mock.calls.length).toBe(1);
    // The host rows stay as they were; the All box may redraw.
    expect(vi.mocked(Checkbox).mock.calls.length).toBeLessThanOrEqual(1);
  });
});
