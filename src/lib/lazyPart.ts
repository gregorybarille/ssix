import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const loads: (() => Promise<unknown>)[] = [];

/**
 * `React.lazy` for a part of the app that `preloadParts` fetches ahead, so that
 * it draws at once. React keeps a Suspense fallback up for 300 ms once it has
 * shown, however fast the chunk came.
 */
export function lazyPart<P>(load: () => Promise<ComponentType<P>>): LazyExoticComponent<ComponentType<P>> {
  let loaded: { default: ComponentType<P> } | undefined;
  const fetch = () => load().then((component) => (loaded = { default: component }));
  loads.push(fetch);
  // Once loaded, a thenable that answers at once: `lazy` then suspends nothing.
  return lazy(() =>
    loaded ? ({ then: (done: (m: typeof loaded) => void) => done(loaded) } as ReturnType<typeof fetch>) : fetch(),
  );
}

/** Fetch every part, one after the other. One that fails is asked for again when it is opened. */
export async function preloadParts(): Promise<void> {
  for (const fetch of loads) await fetch().catch(() => {});
}
