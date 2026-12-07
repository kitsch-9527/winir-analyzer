import { renderHook, render, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useOverflow } from "./use-overflow";

// ── Mock ResizeObserver ──

const mockObserve = vi.fn();
const mockUnobserve = vi.fn();
const mockDisconnect = vi.fn();
let mockResizeCallback: ResizeObserverCallback | null = null;

beforeEach(() => {
  mockObserve.mockClear();
  mockUnobserve.mockClear();
  mockDisconnect.mockClear();
  mockResizeCallback = null;

  vi.stubGlobal(
    "ResizeObserver",
    vi.fn((callback: ResizeObserverCallback) => {
      mockResizeCallback = callback;
      return {
        observe: mockObserve,
        unobserve: mockUnobserve,
        disconnect: mockDisconnect,
      };
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Helper: renders useOverflow inside a real React component so the ref
 *  gets wired before layout effects fire (resolving ResizeObserver tests
 *  that require a real DOM element on mount). */
function renderOverflow(opts?: { deps?: React.DependencyList }) {
  let overflowResult = false;
  function Container() {
    const { ref, overflows } = useOverflow<HTMLDivElement>(opts?.deps);
    overflowResult = overflows;
    return <div ref={ref as React.Ref<HTMLDivElement>} data-testid="el" data-overflows={overflows ? "yes" : "no"} />;
  }
  const { container, unmount } = render(<Container />);
  return {
    el: container.querySelector("[data-testid=el]")! as HTMLDivElement,
    get overflows() { return overflowResult; },
    container,
    unmount,
  };
}

describe("useOverflow", () => {
  it("returns { ref, overflows } with overflows=false initially", () => {
    const { result } = renderHook(() => useOverflow());
    expect(result.current).toHaveProperty("ref");
    expect(result.current).toHaveProperty("overflows", false);
  });

  it("sets overflows=true when scrollWidth > clientWidth", () => {
    const { result, rerender } = renderHook((deps: number = 1) =>
      useOverflow([deps]),
    );

    const el = document.createElement("div");
    Object.defineProperty(el, "scrollWidth", { value: 200, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 100, configurable: true });
    (result.current.ref as { current: HTMLDivElement | null }).current = el;

    // Trigger re-check via deps change
    rerender(2);

    expect(result.current.overflows).toBe(true);
  });

  it("sets overflows=false when scrollWidth <= clientWidth", () => {
    const { result, rerender } = renderHook((deps: number = 1) =>
      useOverflow([deps]),
    );

    const el = document.createElement("div");
    Object.defineProperty(el, "scrollWidth", { value: 100, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 200, configurable: true });
    (result.current.ref as { current: HTMLDivElement | null }).current = el;

    rerender(2);

    expect(result.current.overflows).toBe(false);
  });

  it("updates overflows when ResizeObserver fires a resize", () => {
    const { el } = renderOverflow();

    // ResizeObserver was created on mount (ref wired before layout effects).
    // Mutate the live element's dimensions, then trigger the observer.
    Object.defineProperty(el, "scrollWidth", { value: 200, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 100, configurable: true });

    act(() => {
      mockResizeCallback!([], undefined!);
    });

    expect(el.getAttribute("data-overflows")).toBe("yes");
  });

  it("disconnects ResizeObserver on unmount", () => {
    const { unmount } = renderOverflow();
    unmount();
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it("handles null ref gracefully (no crash)", () => {
    // Default hook has ref.current = null → check() should be a no-op
    const { result } = renderHook(() => useOverflow());
    expect(result.current.overflows).toBe(false);
  });
});
