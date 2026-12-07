import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { EvtxViewRenderer } from "./index";

const mockNavigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

const sampleSourceEvtx = {
  path: "test.evtx",
  module: "evtx-analysis",
  label: "Test EVTX",
  render: "evtx-view" as const,
  badge: 0,
  duration: 0.1,
  summary: null,
  error: null,
};

const sampleSourceDb = {
  path: "output/events.db",
  module: "evtx-analysis",
  label: "Parsed Events",
  render: "evtx-view" as const,
  badge: 0,
  duration: 0.1,
  summary: "Security · 45 events",
  error: null,
};

const sampleEventsResult = {
  events: [
    {
      event_record_id: 1,
      timestamp: "2026-07-10T08:00:00Z",
      provider_name: "Security-Auditing",
      event_id: 4625,
      level: 2,
      level_name: "错误",
      task_category: "登录",
      message: "登录失败：帐户名 Administrator。",
    },
    {
      event_record_id: 2,
      timestamp: "2026-07-10T08:05:00Z",
      provider_name: "Kernel-Power",
      event_id: 41,
      level: 3,
      level_name: "警告",
      task_category: "开机/唤醒",
      message: "系统未正常关机。",
    },
  ],
  total: 2,
};

const sampleAnalysisMeta = {
  version: 1,
  source_path: "test.evtx",
  evtx_file: "test.evtx",
  db_file: "events.db",
  parsed_at: "2026-01-01T00:00:00Z",
  total_events: 2,
  channels: ["Security"],
  messages_db: "",
  rules: [],
  duration_secs: 1.0,
};

const sampleEventDetail = {
  event_record_id: 1,
  timestamp: "2026-07-10T08:00:00Z",
  provider_name: "Security-Auditing",
  provider_guid: null,
  event_id: 4625,
  level: 2,
  level_name: "错误",
  severity: "错误",
  task_category: "登录",
  opcode: null,
  keywords: null,
  keywords_name: null,
  channel: "Security",
  computer: "PC-1",
  process_id: 4,
  thread_id: 123,
  user_name: "Administrator",
  user_sid: null,
  activity_id: null,
  related_activity_id: null,
  message: "登录失败：帐户名 Administrator。",
  event_data: null,
  raw_xml: null,
};

describe("EvtxViewRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // happy-dom 无 ResizeObserver：VirtualTable 挂载要测量视口
    vi.stubGlobal("ResizeObserver", vi.fn(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows rule selector for .evtx source when no prior analysis", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file") return Promise.reject("no analysis");
      return Promise.resolve([]);
    });
    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceEvtx} reportRoot="/r" />
      </MemoryRouter>,
    );
    expect(await screen.findByText("请选择规则目录")).toBeTruthy();
    // 规则目录空起步(不预填 EVTX 所在目录)→ 不应触发 list_rules/通道扫描
    expect(mockInvoke).not.toHaveBeenCalledWith("list_rules", expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith("scan_evtx_channels", expect.anything());
  });

  it("loads events and shows grid for .db source", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file")
        return Promise.resolve({
          db_path: "/r/output/events.db",
          total_records: 2,
          render: "evtx-view",
          session_id: "test-session",
        });
      if (cmd === "operator_meta") return Promise.resolve(sampleAnalysisMeta);
      if (cmd === "operator_query_events") return Promise.resolve(sampleEventsResult);
      return Promise.reject("unknown");
    });

    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceDb} reportRoot="/r" />
      </MemoryRouter>,
    );

    // Should show the toolbar with file info
    expect(await screen.findByText("📋 事件查看器")).toBeTruthy();

    // Should show event data in the grid
    expect(await screen.findByText("4625")).toBeTruthy();
    expect(screen.getByText("41")).toBeTruthy();
    expect(screen.getByText("Security-Auditing")).toBeTruthy();

    // Should show total event count
    expect(screen.getByText(/共 2 条事件/)).toBeTruthy();

    // v2：侧栏已下线——搜索收敛到工具栏，结构化筛选走对话框
    expect(screen.getByPlaceholderText(/全文搜索/)).toBeTruthy();
    expect(screen.getByText(/⛭ 筛选/)).toBeTruthy();
    expect(screen.queryByText("🔍 搜索")).toBeNull();
    expect(screen.queryByText("⚡ 快速分析")).toBeNull();
  });

  it("shows empty state when no data", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file")
        return Promise.resolve({
          db_path: "/r/output/events.db",
          total_records: 0,
          render: "evtx-view",
          session_id: "test-session",
        });
      if (cmd === "operator_meta") return Promise.resolve(sampleAnalysisMeta);
      if (cmd === "operator_query_events") {
        return Promise.resolve({ events: [], total: 0 });
      }
      return Promise.reject("unknown");
    });

    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceDb} reportRoot="/r" />
      </MemoryRouter>,
    );
    expect(await screen.findByText("无匹配事件")).toBeTruthy();
  });

  it("loads event detail on row selection", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file")
        return Promise.resolve({
          db_path: "/r/output/events.db",
          total_records: 2,
          render: "evtx-view",
          session_id: "test-session",
        });
      if (cmd === "operator_meta") return Promise.resolve(sampleAnalysisMeta);
      if (cmd === "operator_query_events") return Promise.resolve(sampleEventsResult);
      if (cmd === "operator_event_detail") return Promise.resolve(sampleEventDetail);
      return Promise.reject("unknown");
    });

    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceDb} reportRoot="/r" />
      </MemoryRouter>,
    );

    // Wait for grid to render
    expect(await screen.findByText("4625")).toBeTruthy();

    // Find and click a data cell (VirtualTable 行点击)
    fireEvent.click(screen.getByText("41"));

    // Detail panel should show the new v2 tab bar
    expect(await screen.findByText("⚙ 详细信息")).toBeTruthy();
    expect(await screen.findByText(/Record ID 1 · Security/)).toBeTruthy();
  });

  it("re-analyze button returns to selector", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file")
        return Promise.resolve({
          db_path: "/r/output/events.db",
          total_records: 2,
          render: "evtx-view",
          session_id: "test-session",
        });
      if (cmd === "operator_meta") return Promise.resolve(sampleAnalysisMeta);
      if (cmd === "operator_query_events") return Promise.resolve(sampleEventsResult);
      return Promise.resolve([]);
    });

    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceDb} reportRoot="/r" />
      </MemoryRouter>,
    );

    // Wait for toolbar to render
    expect(await screen.findByText("📋 事件查看器")).toBeTruthy();

    // Click re-analyze
    fireEvent.click(screen.getByText("重新分析"));
    expect(await screen.findByText("请选择规则目录")).toBeTruthy();
  });

  it("switches to stats view and renders stat cards + scenario rows", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_load_file")
        return Promise.resolve({
          db_path: "/r/output/events.db",
          total_records: 2,
          render: "evtx-view",
          session_id: "test-session",
        });
      if (cmd === "operator_meta") return Promise.resolve(sampleAnalysisMeta);
      if (cmd === "operator_query_events") return Promise.resolve(sampleEventsResult);
      if (cmd === "operator_event_stats")
        return Promise.resolve({
          has_stats: true,
          severity: [{ name: "错误", count: 12 }],
          channel: [{ name: "Security", count: 30 }],
          source: [{ name: "Svc", count: 30 }],
          computer: [{ name: "PC-1", count: 30 }],
          event_id: [{ event_id: 7036, provider_name: "Svc", count: 9 }],
          hourly: [{ hour_bucket: "2026-10-02 10", count: 4 }],
        });
      if (cmd === "operator_scenario_tables")
        return Promise.resolve([{ name: "security_events", row_count: 7 }]);
      if (cmd === "operator_scenario_data")
        return Promise.resolve({
          columns: ["event_id", "message"],
          rows: [["4624", "logon"]],
        });
      return Promise.reject("unknown");
    });

    render(
      <MemoryRouter>
        <EvtxViewRenderer source={sampleSourceDb} reportRoot="/r" />
      </MemoryRouter>,
    );
    expect(await screen.findByText("📋 事件查看器")).toBeTruthy();

    // 切到统计视图
    fireEvent.click(screen.getByText("统计"));
    expect(await screen.findByText("级别分布")).toBeTruthy();
    expect(screen.getByText("Top EventID")).toBeTruthy();
    expect(screen.getByText(/每小时事件量/)).toBeTruthy();
    expect(screen.getByText(/security_events · 7/)).toBeTruthy();

    // 点开场景表 → 动态列行渲染
    fireEvent.click(screen.getByText(/security_events · 7/));
    expect(await screen.findByText("logon")).toBeTruthy();

    // 切回事件列表
    fireEvent.click(screen.getByText("事件列表"));
    expect(await screen.findByText("4625")).toBeTruthy();
  });
});
