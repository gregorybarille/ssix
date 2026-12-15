/**
 * A connection's or a tag's color, as a short straight bar down the left edge
 * of its row, tile or tab. It sits inside the element (which must be
 * `relative`) and takes no width, so a colored row lines up with one without
 * a color; a border would curve along rounded corners and push the content.
 */
export function ColorStripe({ color }: { color?: string }) {
  if (!color) return null;
  return (
    <span
      aria-hidden="true"
      data-color-stripe=""
      className="pointer-events-none absolute inset-y-1.5 left-0.5 w-[3px] rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}
