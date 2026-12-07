import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { StatsPanel } from "./StatsPanel";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

const emptyStats = {
  has_stats: false,
  severity: [],
  channel: [],
  source: [],
  computer: [],
  event_id: [],
  hourly: [],
};

const sampleStats = {
  has_stats: true,
  severity: [{ name: "错误", count: 12 }],
  channel: [{ name: "Security", count: 30 }],
  source: [{ name: "Svc", count: 30 }],
  computer: [{ name: "PC-1", count: 30 }],
  event_id: [{ event_id: 7036, provider_name: "Svc", count: 9 }],
  hourly: [{ hour_bucket: "2026-10-02 10", count: 4 }],
};

describe("StatsPanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders guidance when the analysis DB has no stat tables", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_event_stats") return Promise.resolve(emptyStats);
      if (cmd === "operator_scenario_tables") return Promise.resolve([]);
      return Promise.reject("unknown");
    });
    render(<StatsPanel sessionId="s1" />);
    expect(await screen.findByText(/没有统计数据/)).toBeTruthy();
  });

  it("renders stat cards and scenario chips", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_event_stats") return Promise.resolve(sampleStats);
      if (cmd === "operator_scenario_tables")
        return Promise.resolve([{ name: "security_events", row_count: 7 }]);
      return Promise.reject("unknown");
    });
    render(<StatsPanel sessionId="s1" />);
    expect(await screen.findByText("级别分布")).toBeTruthy();
    expect(screen.getByText("Top EventID")).toBeTruthy();
    expect(screen.getByText("Top Provider")).toBeTruthy();
    expect(screen.getByText(/每小时事件量/)).toBeTruthy();
    expect(screen.getByText(/security_events · 7/)).toBeTruthy();
  });

  it("shows error card when stats loading fails", async () => {
    mockInvoke.mockRejectedValue(new Error("会话不存在: s1"));
    render(<StatsPanel sessionId="s1" />);
    expect(await screen.findByText("统计加载失败")).toBeTruthy();
  });
});
