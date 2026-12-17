import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { useFirstScreen } from "@/hooks/useFirstScreen";

const list = (n: number) => Array.from({ length: n }, (_, i) => i);

it("draws the first screen of a long list first, then all of it", () => {
  const drawn: number[] = [];
  const List = ({ rows }: { rows: number[] }) => {
    drawn.push(useFirstScreen(rows).length);
    return null;
  };
  const all = list(1000);
  const { rerender } = render(<List rows={[]} />);
  rerender(<List rows={all} />);
  expect(drawn.find((n) => n > 0)).toBe(60);
  expect(drawn.at(-1)).toBe(1000);

  // A search that leaves a few rows, then is cleared.
  rerender(<List rows={list(5)} />);
  drawn.length = 0;
  rerender(<List rows={all} />);
  expect(drawn[0]).toBe(60);
  expect(drawn.at(-1)).toBe(1000);
});

it("draws as far as the row the keys go to, at once", () => {
  const drawn: number[] = [];
  const List = ({ rows, need }: { rows: number[]; need: number }) => {
    drawn.push(useFirstScreen(rows, need).length);
    return null;
  };
  render(<List rows={list(1000)} need={400} />);
  expect(drawn[0]).toBe(400);
  expect(drawn.at(-1)).toBe(1000);
});
