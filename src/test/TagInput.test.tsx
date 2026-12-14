import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { TagInput } from "@/components/ui/tag-input";

function Harness({ initial = [] as string[] }: { initial?: string[] }) {
  const [tags, setTags] = useState<string[]>(initial);
  return (
    <div>
      <TagInput value={tags} onChange={setTags} placeholder="add" />
      <div data-testid="dump">{tags.join("|")}</div>
    </div>
  );
}

describe("TagInput", () => {
  it("commits on Space, and keeps the space out", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "web" } });
    expect(fireEvent.keyDown(input, { key: " " })).toBe(false);
    expect(screen.getByTestId("dump").textContent).toBe("web");
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "prod" } });
    fireEvent.keyDown(input, { key: " " });
    expect(screen.getByTestId("dump").textContent).toBe("web|prod");
  });

  it("a Space on an empty buffer adds nothing", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    fireEvent.keyDown(input, { key: " " });
    expect(screen.getByTestId("dump").textContent).toBe("");
  });

  it("splits pasted text on spaces and commas, without duplicates", () => {
    render(<Harness initial={["Prod"]} />);
    const input = screen.getByPlaceholderText("") as HTMLInputElement;
    fireEvent.change(input, { target: { value: " web  prod,eu, web " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("dump").textContent).toBe("Prod|web|eu");
    expect(input.value).toBe("");
  });

  it("splits what is left in the field on blur", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    fireEvent.change(input, { target: { value: "needs review" } });
    fireEvent.blur(input);
    expect(screen.getByTestId("dump").textContent).toBe("needs|review");
  });

  it("keeps a tag saved earlier with a space as it is", () => {
    render(<Harness initial={["needs review"]} />);
    expect(screen.getByTestId("dump").textContent).toBe("needs review");
    expect(screen.getByLabelText("Remove tag needs review")).toBeInTheDocument();
  });

  it("never commits while an input method is composing", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    fireEvent.change(input, { target: { value: "にほん" } });
    fireEvent.keyDown(input, { key: " ", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    // WebKit: the confirming key after the composition ended.
    fireEvent.keyDown(input, { key: " ", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(screen.getByTestId("dump").textContent).toBe("");
  });

  it("creates a chip when pressing enter", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    fireEvent.change(input, { target: { value: "beta" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("dump").textContent).toBe("beta");
  });

  it("creates a chip when pressing comma", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    fireEvent.change(input, { target: { value: "gamma" } });
    fireEvent.keyDown(input, { key: "," });
    expect(screen.getByTestId("dump").textContent).toBe("gamma");
  });

  it("dedupes tags case-insensitively", () => {
    render(<Harness initial={["Prod"]} />);
    const input = screen.getByPlaceholderText("");
    fireEvent.change(input, { target: { value: "prod" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("dump").textContent).toBe("Prod");
  });

  it("removes the last chip on backspace when the buffer is empty", () => {
    render(<Harness initial={["one", "two"]} />);
    const input = screen.getByPlaceholderText("");
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(screen.getByTestId("dump").textContent).toBe("one");
  });

  it("removes a chip via its X button", () => {
    render(<Harness initial={["one", "two", "three"]} />);
    const remove = screen.getByLabelText("Remove tag two");
    fireEvent.click(remove);
    expect(screen.getByTestId("dump").textContent).toBe("one|three");
  });

  it("wraps the chip strip in a role=list with one listitem per tag", () => {
    render(<Harness initial={["a", "b", "c"]} />);
    const list = screen.getByRole("list", { name: /tags/i });
    expect(list).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("suppresses browser autocomplete on the draft input", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("add");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("autocorrect", "off");
    expect(input).toHaveAttribute("autocapitalize", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
  });
});
