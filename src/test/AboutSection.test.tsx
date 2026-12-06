import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AboutSection } from "@/components/settings/AboutSection";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useUpdateStore } from "@/store/useUpdateStore";
import { invoke } from "@/lib/tauri";
import {
  APP_LICENSE_URL,
  APP_REPOSITORY_URL,
  filterPackages,
  type ThirdPartyPackage,
} from "@/lib/appInfo";

const open = vi.hoisted(() => vi.fn());
const getVersion = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-shell", () => ({ open }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion }));
vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

describe("filterPackages", () => {
  const packages: ThirdPartyPackage[] = [
    { name: "react", version: "19.0.0", license: "MIT", source: "npm" },
    { name: "OpenSSL", license: "Apache-2.0", source: "native" },
  ];

  it("matches a name or a licence whatever the case, and keeps all on empty", () => {
    expect(filterPackages(packages, "openssl").map((p) => p.name)).toEqual(["OpenSSL"]);
    expect(filterPackages(packages, " mit ").map((p) => p.name)).toEqual(["react"]);
    expect(filterPackages(packages, "  ")).toBe(packages);
    expect(filterPackages(packages, "nothing")).toEqual([]);
  });
});

const renderAbout = (applySettings = vi.fn()) =>
  render(
    <AboutSection
      form={{ ...useSettingsStore.getState().settings, update_check: true }}
      applySettings={applySettings}
    />,
  );

describe("AboutSection", () => {
  beforeEach(() => {
    open.mockReset().mockResolvedValue(undefined);
    getVersion.mockReset().mockResolvedValue("1.2.3");
  });

  it("names the version and the author", async () => {
    renderAbout();
    await waitFor(() => expect(screen.getByTestId("about-version")).toHaveTextContent("1.2.3"));
    expect(screen.getByTestId("about-author")).toHaveTextContent("Gregory Barillé");
  });

  it("says the version is not known rather than show nothing", async () => {
    getVersion.mockRejectedValue(new Error("no"));
    renderAbout();
    await waitFor(() => expect(getVersion).toHaveBeenCalled());
    expect(screen.getByTestId("about-version")).toHaveTextContent("Unknown");
  });

  it("opens the project's links in the browser", async () => {
    const user = userEvent.setup();
    renderAbout();
    await user.click(screen.getByTestId("about-repository-link"));
    await user.click(screen.getByTestId("about-license-link"));
    expect(open.mock.calls.map(([url]) => url)).toEqual([APP_REPOSITORY_URL, APP_LICENSE_URL]);
  });

  it("shows why a link would not open", async () => {
    open.mockRejectedValue(new Error("No browser here"));
    const user = userEvent.setup();
    renderAbout();
    await user.click(screen.getByTestId("about-repository-link"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No browser here");
  });

  it("loads the licence list when asked, and filters it", async () => {
    const user = userEvent.setup();
    renderAbout();
    expect(screen.queryByTestId("about-licenses-list")).not.toBeInTheDocument();

    const toggle = screen.getByTestId("about-licenses-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await screen.findByTestId("about-licenses-list");
    expect(screen.getAllByTestId("about-license-row").length).toBeGreaterThan(100);

    await user.type(screen.getByTestId("about-licenses-filter"), "libssh2");
    const names = screen.getAllByTestId("about-license-row").map((row) => row.dataset.name);
    expect(names).toContain("libssh2");
    expect(names).not.toContain("react");

    await user.type(screen.getByTestId("about-licenses-filter"), "no such thing");
    expect(screen.getByText("Nothing matches.")).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByTestId("about-licenses-list")).not.toBeInTheDocument();
  });
});

describe("AboutSection update check", () => {
  beforeEach(() => {
    open.mockReset().mockResolvedValue(undefined);
    getVersion.mockReset().mockResolvedValue("1.1.0");
    vi.mocked(invoke).mockReset();
    useUpdateStore.setState({ result: null, checking: false, error: null });
  });

  it("offers a newer release with its notes and a link to its page, nothing more", async () => {
    const url = "https://github.com/gregorybarille/ssix/releases/tag/v1.2.0";
    vi.mocked(invoke).mockResolvedValue({ current: "1.1.0", latest: "1.2.0", newer: true, url, notes: "Added: things" });
    renderAbout();
    await userEvent.click(screen.getByTestId("about-check-updates"));
    expect(await screen.findByTestId("about-update-status")).toHaveTextContent("Version 1.2.0 is available.");
    expect(screen.getByTestId("about-update-notes")).toHaveTextContent("Added: things");
    await userEvent.click(screen.getByTestId("about-update-download"));
    expect(open).toHaveBeenCalledWith(url);
    expect(invoke).toHaveBeenCalledWith("check_for_update");
  });

  it("says when this is the latest, and why a check failed", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ current: "1.1.0", latest: "1.1.0", newer: false, url: "u", notes: "" });
    renderAbout();
    await userEvent.click(screen.getByTestId("about-check-updates"));
    await waitFor(() => expect(screen.getByTestId("about-update-status")).toHaveTextContent("You have the latest version."));
    expect(screen.queryByTestId("about-update-download")).toBeNull();
    vi.mocked(invoke).mockRejectedValueOnce("Could not reach GitHub: offline");
    await userEvent.click(screen.getByTestId("about-check-updates"));
    await waitFor(() => expect(screen.getByTestId("about-update-status")).toHaveTextContent("Could not reach GitHub: offline"));
  });

  it("turns the check at start off", async () => {
    const applySettings = vi.fn();
    renderAbout(applySettings);
    await userEvent.click(screen.getByRole("switch", { name: /check for updates at start/i }));
    expect(applySettings).toHaveBeenCalledWith({ update_check: false });
  });
});

