import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useTreeDimensions } from "./use-tree-dimensions";
import type React from "react";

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

// ── Helpers ──

function createMockRef(dimensions: { width: number; height: number }) {
  const el = document.createElement("div");
  Object.defineProperty(el, "getBoundingClientRect", {
    value: () => ({
      width: dimensions.width,
      height: dimensions.height,
      top: 0,
      left: 0,
      right: dimensions.width,
      bottom: dimensions.height,
      x: 0,
      y: 0,
      toJSON: () => JSON.stringify(dimensions),
    }),
    configurable: true,
  });
  return { current: el } as React.RefObject<HTMLDivElement | null>;
}

function updateMockRef(
  ref: React.RefObject<HTMLDivElement | null>,
  dimensions: { width: number; height: number },
) {
  const el = ref.current!;
  Object.defineProperty(el, "getBoundingClientRect", {
    value: () => ({
      width: dimensions.width,
      height: dimensions.height,
      top: 0,
      left: 0,
      right: dimensions.width,
      bottom: dimensions.height,
      x: 0,
      y: 0,
      toJSON: () => JSON.stringify(dimensions),
    }),
    configurable: true,
  });
}

// ── Tests ──

describe("useTreeDimensions", () => {
  it("returns initial dimensions from getBoundingClientRect on mount", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { result } = renderHook(() => useTreeDimensions(ref));

    expect(result.current).toEqual({ width: 800, height: 600 });
  });

  it("observes the element via ResizeObserver", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    renderHook(() => useTreeDimensions(ref));

    expect(mockObserve).toHaveBeenCalledWith(ref.current);
  });

  it("updates dimensions when ResizeObserver fires a resize", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { result } = renderHook(() => useTreeDimensions(ref));
    expect(result.current).toEqual({ width: 800, height: 600 });

    updateMockRef(ref, { width: 1024, height: 768 });

    act(() => {
      mockResizeCallback!([], undefined!);
    });

    expect(result.current).toEqual({ width: 1024, height: 768 });
  });

  it("disconnects ResizeObserver on unmount", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { unmount } = renderHook(() => useTreeDimensions(ref));

    expect(mockDisconnect).not.toHaveBeenCalled();

    unmount();

    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it("skips measurements where width <= 1 (guaranteed layout guard)", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { result } = renderHook(() => useTreeDimensions(ref));
    expect(result.current).toEqual({ width: 800, height: 600 });

    updateMockRef(ref, { width: 0, height: 600 });

    act(() => {
      mockResizeCallback!([], undefined!);
    });

    expect(result.current).toEqual({ width: 800, height: 600 });
  });

  it("skips measurements where height <= 1 (guaranteed layout guard)", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { result } = renderHook(() => useTreeDimensions(ref));
    expect(result.current).toEqual({ width: 800, height: 600 });

    updateMockRef(ref, { width: 800, height: 1 });

    act(() => {
      mockResizeCallback!([], undefined!);
    });

    expect(result.current).toEqual({ width: 800, height: 600 });
  });

  it("does not re-render when dimensions are unchanged (reference equality optimization)", () => {
    const ref = createMockRef({ width: 800, height: 600 });
    const { result } = renderHook(() => useTreeDimensions(ref));
    const initial = result.current;

    act(() => {
      mockResizeCallback!([], undefined!);
    });

    expect(result.current).toBe(initial);
  });

  it("handles null ref gracefully and returns { width: 0, height: 0 }", () => {
    const ref = { current: null } as React.RefObject<HTMLDivElement | null>;
    const { result } = renderHook(() => useTreeDimensions(ref));

    expect(result.current).toEqual({ width: 0, height: 0 });
  });
});
