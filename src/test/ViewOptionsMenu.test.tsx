import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ViewOptionsMenu } from "@/components/common/ViewOptionsMenu";
import { useSettingsStore } from "@/store/useSettingsStore";

it("ticks the size in use, and reports the one picked", () => {
  act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, item_size: "compact" } })));
  const onChange = vi.fn();
  render(<ViewOptionsMenu onSizeChange={onChange} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "View options" }), { key: "Enter" });
  // Only Connections has addresses to hide.
  expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  expect(screen.getAllByRole("menuitemradio").map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
    ["Compact", "true"],
    ["Normal", "false"],
    ["Large", "false"],
  ]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Large" }));
  expect(onChange).toHaveBeenCalledWith("large");
});

it("turns the addresses off", () => {
  const onShow = vi.fn();
  render(<ViewOptionsMenu onSizeChange={vi.fn()} onShowAddressesChange={onShow} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "View options" }), { key: "Enter" });
  const item = screen.getByRole("menuitemcheckbox", { name: "Show addresses" });
  expect(item).toHaveAttribute("aria-checked", "true");
  fireEvent.click(item);
  expect(onShow).toHaveBeenCalledWith(false);
});
