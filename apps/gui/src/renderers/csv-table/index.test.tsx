import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CsvTableRenderer } from "./index";

// ── Mock pipeline (operator system) ──

const mockLoadCsvOperator = vi.fn();
const mockCreateOperatorPageLoader = vi.fn();

vi.mock("~/pipelines/csv", () => ({
  loadCsvOperator: (...args: unknown[]) => mockLoadCsvOperator(...args),
  createOperatorPageLoader: (...args: unknown[]) =>
    mockCreateOperatorPageLoader(...args),
}));

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  // happy-dom 无 ResizeObserver
  vi.stubGlobal(
    "ResizeObserver",
    vi.fn(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sampleHeaders = [
  { name: "Name", col_type: "String" },
  { name: "PID", col_type: "String" },
  { name: "CPU", col_type: "String" },
];

const sampleRows = [
  { Name: "chrome.exe", PID: "1234", CPU: "2.5" },
  { Name: "explorer.exe", PID: "5678", CPU: "1.2" },
  { Name: "svchost.exe", PID: "9012", CPU: "0.8" },
];

const sampleSource = {
  path: "system/procList.csv",
  module: "process-tree",
  label: "进程列表",
  render: "csv-table" as const,
  badge: 0,
  duration: 1.0,
  summary: null,
  error: null,
};

function setupMocks() {
  mockLoadCsvOperator.mockResolvedValue({
    sessionId: "test-session-123",
    totalRecords: 3,
    headers: sampleHeaders,
  });

  const mockLoadPage = vi.fn().mockResolvedValue({
    rows: sampleRows,
    total: 3,
  });
  mockCreateOperatorPageLoader.mockReturnValue(mockLoadPage);
}

describe("CsvTableRenderer", () => {
  it("shows loading state while operator load is pending", () => {
    mockLoadCsvOperator.mockReturnValue(new Promise(() => {}));

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(screen.getByText("加载数据中...")).toBeTruthy();
  });

  it("renders VirtualTable headers and cells after loading", async () => {
    setupMocks();

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("chrome.exe")).toBeTruthy();
    expect(screen.getByText("explorer.exe")).toBeTruthy();
    expect(screen.getByText("svchost.exe")).toBeTruthy();
    expect(screen.getByText("Name")).toBeTruthy();
    expect(screen.getByText("PID")).toBeTruthy();
    expect(screen.getByText("CPU")).toBeTruthy();
    expect(screen.getByText("3 列")).toBeTruthy();
  });

  it("calls loadCsvOperator with correct arguments", async () => {
    setupMocks();

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("chrome.exe");

    expect(mockLoadCsvOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "system/procList.csv",
    );
  });

  it("creates operator page loader with session ID", async () => {
    setupMocks();

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("chrome.exe");

    expect(mockCreateOperatorPageLoader).toHaveBeenCalledWith({
      sessionId: "test-session-123",
      headers: sampleHeaders,
    });
  });

  it("cycles the three display modes via the toolbar toggle", async () => {
    setupMocks();

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("chrome.exe");

    // 默认：仅表格
    expect(screen.queryByText("查看列")).toBeNull();

    // → 列预览
    fireEvent.click(screen.getByRole("button", { name: /切换显示模式.*仅表格/ }));
    expect(screen.getByText("查看列")).toBeTruthy();

    // → 字段表
    fireEvent.click(screen.getByRole("button", { name: /切换显示模式.*列预览/ }));
    expect(screen.getByText("选中行详情")).toBeTruthy();
  });

  it("shows error state on load failure", async () => {
    mockLoadCsvOperator.mockRejectedValue(new Error("Failed to load CSV"));

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("Error: Failed to load CSV")).toBeTruthy();
  });

  it("shows empty state when no data returned", async () => {
    mockLoadCsvOperator.mockResolvedValue({
      sessionId: "empty-session",
      totalRecords: 0,
      headers: [],
    });

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("无数据")).toBeTruthy();
  });

  it("does not call store_csv_table (legacy removed)", async () => {
    setupMocks();

    render(
      <CsvTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("chrome.exe");

    // Legacy store_csv_table should NOT be called
    const storeCall = mockInvoke.mock.calls.find(
      (args: unknown[]) => (args as string[])[0] === "store_csv_table",
    );
    expect(storeCall).toBeUndefined();
  });
});
