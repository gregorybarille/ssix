import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommitInput, NumberInput, OptionalNumberInput } from "@/components/ui/number-input";

function parseOneToTwenty(text: string): number | undefined {
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) ? Math.min(20, Math.max(1, n)) : undefined;
}

/** Holds the value, as a settings form does. */
function Harness({ onCommit }: { onCommit: (value: number) => void }) {
  const [value, setValue] = useState(5);
  return (
    <NumberInput
      data-testid="field"
      value={value}
      parse={parseOneToTwenty}
      onCommit={(next) => {
        onCommit(next);
        setValue(next);
      }}
    />
  );
}

function renderField() {
  const onCommit = vi.fn();
  render(<Harness onCommit={onCommit} />);
  return { field: screen.getByTestId("field"), onCommit };
}

describe("NumberInput", () => {
  it("can be emptied, and takes the value back when left empty", () => {
    const { field, onCommit } = renderField();
    fireEvent.change(field, { target: { value: "" } });
    expect(field).toHaveValue(null);

    fireEvent.blur(field);
    expect(field).toHaveValue(5);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("lets a number be typed digit by digit, and commits it when left", () => {
    const { field, onCommit } = renderField();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.change(field, { target: { value: "1" } });
    fireEvent.change(field, { target: { value: "10" } });
    expect(field).toHaveValue(10);
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.blur(field);
    expect(field).toHaveValue(10);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(10);
  });

  it("commits what was typed when it leaves the screen without a blur", () => {
    const onCommit = vi.fn();
    const { unmount } = render(<Harness onCommit={onCommit} />);
    fireEvent.change(screen.getByTestId("field"), { target: { value: "12" } });
    unmount();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(12);
  });

  it("holds the number to its range only when left", () => {
    const { field, onCommit } = renderField();
    fireEvent.change(field, { target: { value: "50" } });
    expect(field).toHaveValue(50);

    fireEvent.blur(field);
    expect(field).toHaveValue(20);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(20);
  });

  it("commits nothing when the number did not change", () => {
    const { field, onCommit } = renderField();
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: "5" } });
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("follows the value while it is not being edited", () => {
    const { rerender } = render(
      <NumberInput data-testid="field" value={5} parse={parseOneToTwenty} onCommit={vi.fn()} />,
    );
    rerender(
      <NumberInput data-testid="field" value={7} parse={parseOneToTwenty} onCommit={vi.fn()} />,
    );
    expect(screen.getByTestId("field")).toHaveValue(7);
  });
});

describe("CommitInput", () => {
  // WebDriver's clearValue, for one, empties a field without an input event.
  it("commits what the field shows when it is left", () => {
    const onCommit = vi.fn();
    render(<CommitInput aria-label="Folder" value="relative" onCommit={onCommit} />);
    const field = screen.getByLabelText("Folder") as HTMLInputElement;
    field.value = "";
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledWith("");
  });
});

describe("OptionalNumberInput", () => {
  it("keeps the number and says so when letters are typed, which the browser reports as empty", () => {
    const onChange = vi.fn();
    render(
      <OptionalNumberInput value={30} parse={parseOneToTwenty} onChange={onChange} errorId="n-error" data-testid="n" />,
    );
    const input = screen.getByTestId("n");
    // WebKit: "3o" in a number field reads as "" with validity.badInput.
    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true } });
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("data-invalid-input");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number, or leave it empty");

    // A number again, then emptied for real: no override, and no complaint.
    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: false } });
    fireEvent.change(input, { target: { value: "7" } });
    expect(onChange).toHaveBeenLastCalledWith(7);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});
