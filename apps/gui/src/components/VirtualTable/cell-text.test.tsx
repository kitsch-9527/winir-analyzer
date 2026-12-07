import { render, act } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { CsvCellText } from "./cell-text";

// ── Mock ResizeObserver (capture callback for triggering re-check) ──

let resizeCallback: ResizeObserverCallback | null = null;
const resizeObserve = vi.fn();

vi.stubGlobal(
  "ResizeObserver",
  vi.fn((cb: ResizeObserverCallback) => {
    resizeCallback = cb;
    return { observe: resizeObserve, unobserve: vi.fn(), disconnect: vi.fn() };
  }),
);

describe("CsvCellText", () => {
  afterEach(() => {
    vi.clearAllMocks();
    resizeCallback = null;
  });

  it("renders the cell text", () => {
    const { getByText } = render(<CsvCellText value="Hello World" />);
    expect(getByText("Hello World")).toBeTruthy();
  });

  it("renders the span as flex-1 min-w-0 so overflow detection fills the flex cell", () => {
    const { getByText } = render(<CsvCellText value="text" />);
    const el = getByText("text");
    expect(el.className).toContain("flex-1");
    expect(el.className).toContain("min-w-0");
    // MUST be block-level for overflow:hidden to be effective (see useOverflow)
    expect(el.classList.contains("block") || el.classList.contains("inline-block"))
      .toBe(true);
  });

  it("shows tooltip trigger when text overflows its container", () => {
    const { getByText } = render(<CsvCellText value="A long text that should overflow the container" />);
    const el = getByText("A long text that should overflow the container");

    // happy-dom: scrollWidth === clientWidth by default → simulate overflow
    Object.defineProperty(el, "scrollWidth", { value: 300, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 100, configurable: true });

    act(() => {
      resizeCallback!([], undefined!);
    });

    const trigger = getByText("A long text that should overflow the container");
    expect(trigger.getAttribute("data-slot")).toBe("hover-card-trigger");
  });

  it("renders plain span (no tooltip) when text does not overflow", () => {
    const { getByText } = render(<CsvCellText value="short" />);
    const el = getByText("short");

    Object.defineProperty(el, "scrollWidth", { value: 50, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 80, configurable: true });

    act(() => {
      resizeCallback!([], undefined!);
    });

    expect(el.getAttribute("data-slot")).toBeNull();
  });

  it("applies className to the text span", () => {
    const { getByText } = render(<CsvCellText value="test" className="font-mono" />);
    const el = getByText("test");
    expect(el.className).toContain("font-mono");
  });
});