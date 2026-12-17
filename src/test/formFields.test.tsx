import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { FormFields } from "@/components/ui/form-fields";

it("goes back to its end when the fields get shorter than where it was scrolled to", () => {
  const { container, rerender } = render(<FormFields>long</FormFields>);
  const area = container.firstElementChild as HTMLElement;
  const height = (scrollHeight: number) => Object.defineProperty(area, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(area, "clientHeight", { configurable: true, value: 600 });
  height(1000);
  area.scrollTop = 98;
  rerender(<FormFields>longer</FormFields>);
  expect(area.scrollTop).toBe(98);
  height(600);
  rerender(<FormFields>short</FormFields>);
  expect(area.scrollTop).toBe(0);
});
