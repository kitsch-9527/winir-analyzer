import { render, screen, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { JsonTableRenderer } from "./index";

// ── Mock pipeline (operator system) ──

const mockLoadJsonOperator = vi.fn();
const mockCreateJsonOperatorPageLoader = vi.fn();

vi.mock("~/pipelines/json", () => ({
  loadJsonOperator: (...args: unknown[]) => mockLoadJsonOperator(...args),
  createJsonOperatorPageLoader: (...args: unknown[]) =>
    mockCreateJsonOperatorPageLoader(...args),
}));

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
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
  { name: "Key", col_type: "String" },
  { name: "Value", col_type: "String" },
  { name: "Type", col_type: "String" },
];

const sampleRows = [
  { Key: "hostname", Value: "PC-001", Type: "string" },
  { Key: "os_version", Value: "10.0.19045", Type: "string" },
  { Key: "uptime", Value: "3600", Type: "number" },
];

const sampleSource = {
  path: "system/sysinfo.json",
  module: "system-info",
  label: "系统信息",
  render: "json-table" as const,
  badge: 0,
  duration: 0.1,
  summary: null,
  error: null,
};

function setupMocks() {
  mockLoadJsonOperator.mockResolvedValue({
    sessionId: "json-session-123",
    totalRecords: 3,
    headers: sampleHeaders,
  });

  const mockLoadPage = vi.fn().mockResolvedValue({
    rows: sampleRows,
    total: 3,
  });
  mockCreateJsonOperatorPageLoader.mockReturnValue(mockLoadPage);
}

describe("JsonTableRenderer", () => {
  it("shows loading state initially", () => {
    mockLoadJsonOperator.mockReturnValue(new Promise(() => {}));

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(screen.getByText("加载数据中...")).toBeTruthy();
  });

  it("renders VirtualTable headers and cells after loading", async () => {
    setupMocks();

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("PC-001")).toBeTruthy();
    expect(screen.getByText("10.0.19045")).toBeTruthy();
    expect(screen.getByText("3600")).toBeTruthy();
    expect(screen.getByText("Key")).toBeTruthy();
    expect(screen.getByText("Value")).toBeTruthy();
    expect(screen.getByText("Type")).toBeTruthy();
  });

  it("calls loadJsonOperator with correct arguments", async () => {
    setupMocks();

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("Key");

    expect(mockLoadJsonOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "system/sysinfo.json",
    );
  });

  it("creates operator page loader with session ID", async () => {
    setupMocks();

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("Key");

    expect(mockCreateJsonOperatorPageLoader).toHaveBeenCalledWith({
      sessionId: "json-session-123",
      headers: sampleHeaders,
    });
  });

  it("shows error state on load failure", async () => {
    mockLoadJsonOperator.mockRejectedValue(new Error("Failed to load JSON"));

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("Error: Failed to load JSON")).toBeTruthy();
  });

  it("shows empty state when no data returned", async () => {
    mockLoadJsonOperator.mockResolvedValue({
      sessionId: "empty-session",
      totalRecords: 0,
      headers: [],
    });

    render(
      <JsonTableRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("无数据")).toBeTruthy();
  });
});
