import { render, screen, act } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { TruncatedWithTooltip, shouldShowTooltip, TOOLTIP_MAX_CHARS } from "./truncated-with-tooltip";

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

describe("TruncatedWithTooltip", () => {
  afterEach(() => {
    vi.clearAllMocks();
    resizeCallback = null;
  });

  it("renders text children", () => {
    render(
      <TruncatedWithTooltip className="font-mono text-xs">
        Hello World
      </TruncatedWithTooltip>,
    );
    expect(screen.getByText("Hello World")).toBeInTheDocument();
  });

  it("applies className to the text span", () => {
    render(
      <TruncatedWithTooltip className="font-mono text-xs">test</TruncatedWithTooltip>,
    );
    const el = screen.getByText("test");
    expect(el.className).toContain("font-mono");
    expect(el.className).toContain("text-xs");
  });

  it("adds truncate classes on the span", () => {
    render(
      <TruncatedWithTooltip className="text-sm">text</TruncatedWithTooltip>,
    );
    const el = screen.getByText("text");
    expect(el.className).toContain("truncate");
  });

  // ── Bug-reproduction tests (real useOverflow, no mocks) ──

  it("renders as a block-level element so overflow:hidden is effective", () => {
    render(
      <TruncatedWithTooltip className="text-sm">text</TruncatedWithTooltip>,
    );
    const el = screen.getByText("text");

    // BUG: overflow:hidden on display:inline <span> is a no-op →
    // useOverflow always returns overflows=false → tooltip never shows.
    // Fix: must be block/inline-block.
    expect(el.classList.contains("block") || el.classList.contains("inline-block"))
      .toBe(true);
  });

  it("shows tooltip trigger when text overflows its container", () => {
    render(
      <TruncatedWithTooltip className="text-sm">
        A long text that should overflow the container
      </TruncatedWithTooltip>,
    );
    const el = screen.getByText(
      "A long text that should overflow the container",
    );

    // Simulate overflow: the useOverflow hook checks scrollWidth > clientWidth.
    // In happy-dom these are equal by default, so we set them after mount and
    // trigger the ResizeObserver to re-check.
    Object.defineProperty(el, "scrollWidth", { value: 300, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 100, configurable: true });

    act(() => {
      resizeCallback!([], undefined!);
    });

    // Re-query element after re-render — React may have created a new span
    const trigger = screen.getByText(
      "A long text that should overflow the container",
    );
    expect(trigger).toHaveAttribute("data-slot", "hover-card-trigger");
    expect(trigger).toHaveAttribute("data-state", "closed");
  });

  it("renders plain span (no tooltip) when text does not overflow", () => {
    render(
      <TruncatedWithTooltip className="text-sm">short</TruncatedWithTooltip>,
    );

    const el = screen.getByText("short");

    // With scrollWidth === clientWidth, no tooltip attributes expected
    Object.defineProperty(el, "scrollWidth", { value: 50, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 80, configurable: true });

    act(() => {
      resizeCallback!([], undefined!);
    });

    expect(el).not.toHaveAttribute("data-slot");
  });

  it("renders no TooltipContent in container when text fits", () => {
    render(
      <TruncatedWithTooltip className="text-sm">short</TruncatedWithTooltip>,
    );
    const { container } = render(
      <TruncatedWithTooltip className="text-sm">short</TruncatedWithTooltip>,
    );
    expect(container.querySelector('[data-slot="hover-card-content"]')).toBeNull();
  });

  // ── 悬浮全文上限：可交互 HoverCard（可移入滚动）后放宽到 20000；巨型值仍不弹 ──

  it("overflowing 但超长时不弹悬浮（纯函数判据）", () => {
    expect(shouldShowTooltip(true, TOOLTIP_MAX_CHARS)).toBe(true);
    expect(shouldShowTooltip(true, TOOLTIP_MAX_CHARS + 1)).toBe(false);
    expect(shouldShowTooltip(false, 10)).toBe(false);
  });

  it("长事件消息（如 chkdsk 千字级）可弹全文", () => {
    const long = "x".repeat(2000);
    expect(shouldShowTooltip(true, long.length)).toBe(true);
  });
});

describe("shouldShowTooltip", () => {
  it("不溢出就不弹", () => {
    expect(shouldShowTooltip(false, 10)).toBe(false);
    expect(shouldShowTooltip(false, 100000)).toBe(false);
  });

  it("溢出且不超上限才弹", () => {
    expect(shouldShowTooltip(true, 10)).toBe(true);
    expect(shouldShowTooltip(true, TOOLTIP_MAX_CHARS)).toBe(true);
  });

  it("超过上限不弹", () => {
    expect(shouldShowTooltip(true, TOOLTIP_MAX_CHARS + 1)).toBe(false);
    expect(shouldShowTooltip(true, TOOLTIP_MAX_CHARS * 3)).toBe(false);
  });
});
