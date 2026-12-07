// ── useAsyncData: cancel-safe async data loader with loading/error/data states ──
// Eliminates the duplicated "let cancelled = false; ... return () => { cancelled = true }" pattern
// found across 7-8 renderers.

import { useState, useEffect, useRef } from "react";

export interface AsyncDataState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/**
 * Fetch async data with cancel semantics and tri-state (loading/error/data).
 *
 * @param loader - Async function that returns the data. Called on every deps change.
 * @param deps - Dependency array (like useEffect). Loader re-runs when any element changes.
 * @param errorMessage - Fallback error message if loader throws a non-Error.
 */
export function useAsyncData<T>(
  loader: () => Promise<T>,
  deps: readonly unknown[],
  errorMessage?: string,
): AsyncDataState<T> {
  const [state, setState] = useState<AsyncDataState<T>>({
    data: null,
    error: null,
    loading: true,
  });

  // Track the latest loader to avoid stale closures
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    let cancelled = false;

    setState((prev) => ({ ...prev, error: null, loading: true }));

    loaderRef.current()
      .then((data) => {
        if (!cancelled) setState({ data, error: null, loading: false });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error
            ? err.message
            : (errorMessage ?? "Failed to load data");
          setState({ data: null, error: msg, loading: false });
        }
      });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return state;
}
