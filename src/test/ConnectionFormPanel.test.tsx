import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConnectionFormPanel } from "@/components/connections/ConnectionFormPanel";
import { useViewStore } from "@/store/useViewStore";
import type { ConnectionInput } from "@/types";

// The form itself is tested elsewhere: here only what the panel does with a save.
const { saved } = vi.hoisted(() => ({ saved: { input: null as unknown } }));
vi.mock("@/components/connections/ConnectionForm", () => ({
  ConnectionForm: ({ onSubmit }: { onSubmit: (data: unknown) => Promise<void> }) => (
    <button type="button" onClick={() => void onSubmit(saved.input)}>
      save
    </button>
  ),
}));

const handlers = () => ({
  onSubmit: vi.fn().mockResolvedValue(undefined),
  onCloneSubmit: vi.fn().mockResolvedValue(undefined),
  onCreateCredential: vi.fn(),
  onDiscardCredential: vi.fn(),
});

describe("ConnectionFormPanel", () => {
  it("shows a connection saved from Port forwards as another kind where it is listed", async () => {
    const h = handlers();
    act(() => useViewStore.setState({ view: "forwards" }));
    render(<ConnectionFormPanel credentials={[]} {...h} />);
    saved.input = { name: "web", host: "h", port: 22, type: "direct" } as ConnectionInput;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "save" })));
    expect(h.onSubmit).toHaveBeenCalledOnce();
    expect(useViewStore.getState().view).toBe("connections");
  });

  it("stays in Port forwards for a forward", async () => {
    const h = handlers();
    act(() => useViewStore.setState({ view: "forwards" }));
    render(<ConnectionFormPanel credentials={[]} {...h} />);
    saved.input = { name: "tunnel", host: "", port: 22, type: "port_forward" } as unknown as ConnectionInput;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "save" })));
    expect(useViewStore.getState().view).toBe("forwards");
    act(() => useViewStore.setState({ view: "connections" }));
  });
});
