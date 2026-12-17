import { fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import { openAdvancedOptions } from "./connectionForm";

describe("ConnectionForm startup fields", () => {
  it("renders login command and remote path fields", () => {
    render(
      <ConnectionForm
        open
        onOpenChange={vi.fn()}
        credentials={[]}
        onSubmit={async () => {}}
      />
    );
    openAdvancedOptions();

    expect(screen.getByRole("textbox", { name: /login command/i })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /remote path/i })).toBeInTheDocument();
  });

  it("loads login command and remote path from an existing connection", () => {
    render(
      <ConnectionForm
        open
        onOpenChange={vi.fn()}
        credentials={[]}
        onSubmit={async () => {}}
        connection={{
          id: "c1",
          name: "prod",
          host: "host",
          port: 22,
          type: "direct",
          login_command: "sudo su - deploy",
          remote_path: "/srv/app",
        }}
      />
    );

    expect(screen.getByDisplayValue("sudo su - deploy")).toBeInTheDocument();
    expect(screen.getByDisplayValue("/srv/app")).toBeInTheDocument();
  });

  it("fills the tmux command that keeps a session across reconnects", () => {
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={[]} onSubmit={async () => {}} />);
    openAdvancedOptions();
    fireEvent.change(screen.getByRole("textbox", { name: /login command/i }), {
      target: { value: "sudo su - deploy" },
    });
    fireEvent.click(screen.getByTestId("connection-form-login-tmux"));
    expect(screen.getByRole("textbox", { name: /login command/i })).toHaveValue(
      "tmux new-session -A -s ssix",
    );
  });

  it("offers no tmux preset for a forward, which opens no shell", () => {
    render(
      <ConnectionForm
        open
        onOpenChange={vi.fn()}
        credentials={[]}
        onSubmit={async () => {}}
        connection={{
          id: "f1",
          name: "fwd",
          host: "host",
          port: 22,
          type: "port_forward",
          gateway_host: "gw",
          gateway_port: 22,
          gateway_credential_id: "",
          local_port: 8080,
          destination_host: "db",
          destination_port: 5432,
        }}
      />,
    );
    openAdvancedOptions();
    expect(screen.getByRole("textbox", { name: /login command/i })).toBeInTheDocument();
    expect(screen.queryByTestId("connection-form-login-tmux")).toBeNull();
  });
});
