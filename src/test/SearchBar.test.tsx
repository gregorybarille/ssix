import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SearchBar } from "@/components/common/SearchBar";

describe("SearchBar", () => {
  it("renders with placeholder", () => {
    render(
      <SearchBar
        value=""
        onChange={vi.fn()}
        placeholder="Find servers..."
      />
    );
    expect(screen.getByPlaceholderText("Find servers...")).toBeInTheDocument();
  });

  it("calls onChange when typing", () => {
    const onChange = vi.fn();
    render(
      <SearchBar value="" onChange={onChange} />
    );
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "prod" } });
    expect(onChange).toHaveBeenCalledWith("prod");
  });

  it("shows clear button when value is present", () => {
    render(
      <SearchBar value="prod" onChange={vi.fn()} />
    );
    expect(
      screen.getByRole("button", { name: /clear search/i })
    ).toBeInTheDocument();
  });

  it("does not show clear button when value is empty", () => {
    render(
      <SearchBar value="" onChange={vi.fn()} />
    );
    expect(
      screen.queryByRole("button", { name: /clear search/i })
    ).not.toBeInTheDocument();
  });
});
