import { act, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useDialogsStore } from "@/store/useDialogsStore";
import type { Connection } from "@/types";

vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div role="separator" />,
}));
// Never settles: the stores stay on their defaults.
vi.mock("@/lib/tauri", () => ({ invoke: () => new Promise(() => {}) }));

const shell = (id: string) =>
  ({ id, name: id, host: "h", port: 22, type: "direct", tags: ["prod"] }) as Connection;
const tunnel = {
  id: "t",
  name: "tunnel",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "k",
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
  tags: ["prod"],
} as Connection;

describe("the tag group's bulk confirm", () => {
  it.each([
    ["connect", 3],
    ["scp", 2],
  ] as const)(
    "%s counts only the connections it acts on: Connect starts port forwards, a transfer leaves them out",
    (kind, count) => {
      render(<App />);
      act(() =>
        useDialogsStore.getState().setConfirmTagAction({
          kind,
          label: "prod",
          connections: [shell("a"), shell("b"), tunnel],
        }),
      );
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toMatch(new RegExp(`for ${count} connections tagged prod`));
    },
  );
});
