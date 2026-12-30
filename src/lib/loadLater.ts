// A component whose code is fetched only when first needed (or when preload() is called),
// so it stays out of the startup bundle. Deliberately not React.lazy + Suspense: React 19
// holds back content revealed through Suspense for up to ~0.8 s (a 300 ms fallback
// throttle plus a 500 ms render target), which made Settings and the app itself feel slow
// to appear. This renders nothing until the code is there, then the real component.
import { createElement, useEffect, useState, type ComponentType } from "react";

export type LoadLater<P> = ComponentType<P> & { preload: () => Promise<boolean> };

export function loadLater<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LoadLater<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<boolean> | null = null;
  const preload = () => {
    pending ??= load().then(
      (m) => {
        loaded = m.default;
        return true;
      },
      (e) => {
        pending = null; // let a later render try again
        console.error("Focusbox: could not load part of the app.", e);
        return false;
      },
    );
    return pending;
  };
  function Later(props: P) {
    const [, setReady] = useState(loaded !== null);
    useEffect(() => {
      if (loaded) return;
      let live = true;
      void preload().then(() => {
        if (live && loaded) setReady(true);
      });
      return () => {
        live = false;
      };
    }, []);
    return loaded ? createElement(loaded, props) : null;
  }
  return Object.assign(Later, { preload });
}
