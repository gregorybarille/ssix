import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConnectPicker } from "@/components/connections/ConnectPicker";
import type { Connection } from "@/types";

// Called once per row render.
const colors = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/colors", async (actual) => {
  const real = await actual<typeof import("@/lib/colors")>();
  return {
    ...real,
    colorCss: (color?: string) => {
      colors.calls += 1;
      return real.colorCss(color);
    },
  };
});

const conns: Connection[] = Array.from({ length: 200 }, (_, i) => ({
  id: String(i),
  name: `host-${i}`,
  host: `10.0.0.${i}`,
  port: 22,
  type: "direct",
  tags: [],
}));

describe("ConnectPicker renders", () => {
  it("re-renders only the two rows an arrow key changes", () => {
    render(
      <ConnectPicker open onOpenChange={() => {}} connections={conns} credentials={[]} onConnect={() => {}} />,
    );
    const input = screen.getByRole("combobox");
    colors.calls = 0;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(colors.calls).toBeLessThanOrEqual(2);
  });
});
