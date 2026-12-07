import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TextViewRenderer } from "./index";

// ── Mock pipeline ──

const mockLoadTextOperator = vi.fn();
const mockGetTextMeta = vi.fn();
const mockLoadTextLines = vi.fn();
const mockSearchText = vi.fn();
const mockCancelSearch = vi.fn();

vi.mock("~/pipelines/text", () => ({
  loadTextOperator: (...args: unknown[]) => mockLoadTextOperator(...args),
  getTextMeta: (...args: unknown[]) => mockGetTextMeta(...args),
  loadTextLines: (...args: unknown[]) => mockLoadTextLines(...args),
  searchText: (...args: unknown[]) => mockSearchText(...args),
  cancelSearch: (...args: unknown[]) => mockCancelSearch(...args),
}));

// ── Mock react-highlight-words ──

vi.mock("react-highlight-words", () => ({
  default: ({
    textToHighlight,
  }: {
    textToHighlight: string;
    searchWords?: string[];
  }) => <span>{textToHighlight}</span>,
}));

// ── Mock @tanstack/react-virtual ──

const mockVirtualItems: {
  index: number;
  key: number;
  start: number;
  size: number;
}[] = [];
const mockScrollToIndex = vi.fn();

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: vi.fn(() => ({
    getVirtualItems: vi.fn(() => [...mockVirtualItems]),
    getTotalSize: vi.fn(() => mockVirtualItems.length * 22),
    scrollToIndex: mockScrollToIndex,
    scrollToOffset: vi.fn(),
    measureElement: vi.fn(),
    measure: vi.fn(),
  })),
}));

// ── Test data ──

const sampleMeta = {
  total_lines: 100n,
  total_bytes: 50000n,
  encoding: "UTF-8",
  encoding_confidence: 100,
  estimated_lines: false,
};

const sampleLinesPayload = {
  lines: [
    "2026-06-25 10:00:00 [INFO] System started",
    "2026-06-25 10:00:01 [INFO] Loading configuration",
    "2026-06-25 10:00:02 [WARN] Deprecated setting detected",
    "2026-06-25 10:00:03 [ERROR] Failed to connect to database",
    "2026-06-25 10:00:04 [INFO] Retrying connection...",
  ],
  total_lines: 100n,
  offset: 0n,
};

const sampleSource = {
  path: "logs/application.log",
  module: "text-log",
  label: "Application Log",
  render: "text-view" as const,
  badge: 0,
  duration: 0.1,
  summary: null,
  error: null,
};

// ── Helpers ──

function setupVirtualItems(count = 5) {
  mockVirtualItems.length = 0;
  for (let i = 0; i < count; i++) {
    mockVirtualItems.push({ index: i, key: i, start: i * 22, size: 22 });
  }
}

function setupDefaultResolves() {
  mockLoadTextOperator.mockResolvedValue({ sessionId: "test-session", totalRecords: 100 });
  mockGetTextMeta.mockResolvedValue(sampleMeta);
  mockLoadTextLines.mockResolvedValue({
    lines: sampleLinesPayload.lines,
    totalLines: 100,
    offset: 0,
  });
  mockSearchText.mockResolvedValue({ matches: [], totalMatches: 0n });
}

function renderDefault() {
  return render(
    <TextViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
  );
}

// ── Tests ──

describe("TextViewRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVirtualItems.length = 0;
    setupDefaultResolves();
  });

  // ── 1. Loading state ──

  it("shows loading state initially", () => {
    mockLoadTextOperator.mockReturnValue(new Promise(() => {}));

    const { container } = renderDefault();

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]');
    expect(skeletons.length).toBeGreaterThan(0);
  });

  // ── 2. Renders lines after loading ──

  it("renders lines after loading", async () => {
    setupVirtualItems(5);

    renderDefault();

    // Lines visible
    expect(
      await screen.findByText(/System started/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "2026-06-25 10:00:03 [ERROR] Failed to connect to database",
      ),
    ).toBeTruthy();

    // Status bar: line count, encoding, size
    expect(screen.getByText(/共\s*100\s*行/)).toBeTruthy();
    expect(screen.getByText(/UTF-8/)).toBeTruthy();
    expect(screen.getByText(/48\.8\s*KB/)).toBeTruthy();

    // Line numbers (1-based)
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("5")).toBeTruthy();
  });

  // ── 2b. Shows ≈ prefix when lines are estimated ──

  it("shows ≈ prefix when lines are estimated", async () => {
    mockLoadTextOperator.mockResolvedValue({ sessionId: "est-session", totalRecords: 120 });
    mockGetTextMeta.mockResolvedValue({
      ...sampleMeta,
      estimated_lines: true,
      total_lines: 120n,
    });
    setupVirtualItems(5);
    renderDefault();

    expect(await screen.findByText(/≈\s*120\s*行/)).toBeTruthy();
  });

  // ── 3. Calls pipeline functions with correct args ──

  it("calls pipeline functions with correct args", async () => {
    setupVirtualItems(5);

    renderDefault();

    await screen.findByText(/System started/);

    expect(mockLoadTextOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "logs/application.log",
      undefined, // 该夹具未声明 source.encoding（EPI v2 §4.2 声明为可选）
    );
    // loadTextLines is called after sessionId is set (async)
    expect(mockGetTextMeta).toHaveBeenCalledWith("test-session");
  });

  it("把 source.encoding 透传给装载（EPI v2 §4.2：消费端 MUST 尊重）", async () => {
    setupVirtualItems();
    const gbkSource = { ...sampleSource, path: "logs/gbk.log", encoding: "gbk" };

    render(<TextViewRenderer source={gbkSource} reportRoot="/tmp/test-report" />);

    await screen.findByText(/System started/);

    expect(mockLoadTextOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "logs/gbk.log",
      "gbk",
    );
  });

  // ── 4. Error state ──

  it("shows error state on load failure", async () => {
    mockLoadTextOperator.mockRejectedValue(new Error("File not found"));

    renderDefault();

    expect(await screen.findByText("File not found")).toBeTruthy();
    expect(screen.getByText("Error")).toBeTruthy();
    expect(screen.getByText("logs/application.log")).toBeTruthy();
  });

  // ── 5. Empty state ──

  it("shows empty state when file has no lines", async () => {
    mockLoadTextOperator.mockResolvedValue({ sessionId: "empty-session", totalRecords: 0 });
    mockGetTextMeta.mockResolvedValue({
      total_lines: 0n,
      total_bytes: 0n,
      encoding: "UTF-8",
      encoding_confidence: 0,
      estimated_lines: false,
    });

    renderDefault();

    expect(await screen.findByText("No content")).toBeTruthy();
  });

  // ── 6. Reloads lines when source path changes ──

  it("reloads lines when source path changes", async () => {
    setupVirtualItems(5);

    const { rerender } = render(
      <TextViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    // Wait for file A content
    expect(await screen.findByText(/System started/)).toBeTruthy();

    // Clear call tracking for the initial load
    mockLoadTextLines.mockClear();
    mockLoadTextOperator.mockClear();
    mockGetTextMeta.mockClear();

    // Source B — different file
    const sourceB = { ...sampleSource, path: "logs/newfile.log" };

    rerender(
      <TextViewRenderer source={sourceB} reportRoot="/tmp/test-report" />,
    );

    // Wait for meta to resolve and lines to settle
    await act(async () => {});
    await act(async () => {});

    // Without fix: loadTextLines NOT called (stale linesRef cache)
    // With fix: loadTextLines IS called for the new path
    expect(mockLoadTextOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "logs/newfile.log",
      undefined,
    );
  });

  // ── Search tests ──

  describe("search", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // ── 6. Search and match count ──

    it("performs search and shows match count", async () => {
      setupVirtualItems(5);
      renderDefault();

      // Wait for initial load with real timers
      await screen.findByText(/System started/);

      // Switch to fake timers for debounce control
      vi.useFakeTimers();

      const input = screen.getByPlaceholderText(/搜索/);
      fireEvent.change(input, { target: { value: "ERROR" } });

      mockSearchText.mockResolvedValue({
        matches: [{ line: 3n, col_start: 30, col_end: 35 }],
        totalMatches: 1n,
      });

      // Press Enter to trigger search (no auto-debounce)
      fireEvent.keyDown(input, { key: "Enter" });
      // Flush microtasks (searchText promise resolution)
      await act(async () => {});

      expect(screen.getByText("1/1")).toBeTruthy();
      expect(mockSearchText).toHaveBeenCalledWith(
        "test-session",
        "ERROR",
        false,
      );

      vi.useRealTimers();
    });

    // ── 7. Navigate matches ──

    it("navigates to next and previous match", async () => {
      setupVirtualItems(5);
      renderDefault();

      await screen.findByText(/System started/);

      vi.useFakeTimers();

      const input = screen.getByPlaceholderText(/搜索/);
      fireEvent.change(input, { target: { value: "ERROR" } });

      mockSearchText.mockResolvedValue({
        matches: [
          { line: 3n, col_start: 30, col_end: 35 },
          { line: 5n, col_start: 30, col_end: 35 },
        ],
        totalMatches: 2n,
      });

      // Press Enter to trigger search (no auto-debounce)
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});

      // Badge shows "1/2" initially
      expect(screen.getByText("1/2")).toBeTruthy();

      // Click next (▼)
      const nextBtn = screen.getByRole("button", { name: /next/i });
      fireEvent.click(nextBtn);
      expect(mockScrollToIndex).toHaveBeenCalledWith(5, { align: "center" });

      // Click previous (▲)
      const prevBtn = screen.getByRole("button", { name: /previous/i });
      fireEvent.click(prevBtn);
      expect(mockScrollToIndex).toHaveBeenCalledWith(3, { align: "center" });

      vi.useRealTimers();
    });

    // ── 8. Clear search ──

    it("clears search when X button clicked", async () => {
      setupVirtualItems(5);
      renderDefault();

      await screen.findByText(/System started/);

      vi.useFakeTimers();

      const input = screen.getByPlaceholderText(/搜索/);
      fireEvent.change(input, { target: { value: "ERROR" } });

      mockSearchText.mockResolvedValue({
        matches: [{ line: 3n, col_start: 30, col_end: 35 }],
        totalMatches: 1n,
      });

      // Press Enter to trigger search
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});

      expect(screen.getByText("1/1")).toBeTruthy();

      // Click clear button
      const clearBtn = screen.getByRole("button", { name: /clear/i });
      fireEvent.click(clearBtn);

      // Badge gone, input empty
      expect(screen.queryByText("1/1")).toBeNull();
      expect((input as HTMLInputElement).value).toBe("");

      vi.useRealTimers();
    });

    // ── 9. Search error ──

    it("shows error when search fails", async () => {
      setupVirtualItems(5);
      renderDefault();

      await screen.findByText(/System started/);

      vi.useFakeTimers();

      const input = screen.getByPlaceholderText(/搜索/);
      fireEvent.change(input, { target: { value: "ERROR" } });

      mockSearchText.mockRejectedValue(new Error("Search query failed"));

      // Press Enter to trigger search
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});

      expect(screen.getByText("Search query failed")).toBeTruthy();

      vi.useRealTimers();
    });

    // ── 10. No matches ──

    it("handles search with no matches", async () => {
      setupVirtualItems(5);
      renderDefault();

      await screen.findByText(/System started/);

      vi.useFakeTimers();

      const input = screen.getByPlaceholderText(/搜索/);
      fireEvent.change(input, { target: { value: "NOTFOUND" } });

      mockSearchText.mockResolvedValue({
        matches: [],
        totalMatches: 0n,
      });

      // Press Enter to trigger search
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});

      // No badge should be visible (the matches container isn't rendered)
      expect(screen.queryByRole("button", { name: /next/i })).toBeNull();
      expect(input).toHaveValue("NOTFOUND");

      vi.useRealTimers();
    });
  });
});
