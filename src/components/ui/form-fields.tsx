import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * The scrolling fields of a form in the side panel. WebKit on Linux keeps the
 * scroll position when the fields get shorter than it, with nothing left to
 * scroll: the first ones then stay out of reach above.
 */
export function FormFields({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = ref.current!;
    const end = area.scrollHeight - area.clientHeight;
    if (area.scrollTop > end) area.scrollTop = end;
  });
  return (
    <div ref={ref} className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
      {children}
    </div>
  );
}
