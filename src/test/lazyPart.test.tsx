import { Suspense } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { lazyPart, preloadParts } from "@/lib/lazyPart";

it("draws a part fetched ahead at once, with no fallback, and asks again for one that failed", async () => {
  const Ready = lazyPart(async () => () => <p>ready</p>);
  const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(() => <p>late</p>);
  const Late = lazyPart(load);
  await preloadParts();

  render(<Suspense fallback="loading">{<Ready />}</Suspense>);
  expect(screen.getByText("ready")).toBeInTheDocument();

  render(<Suspense fallback="loading">{<Late />}</Suspense>);
  expect(await screen.findByText("late")).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});
