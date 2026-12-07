import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventTable } from "./EventTable";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

const rows = {
  events: [
    {
      event_record_id: 1,
      timestamp: "2026-09-20 10:00:37.000000",
      provider_name: "Application Error",
      event_id: 1000,
      level: 2,
      level_name: "错误",
      task_category: "100",
      message: "应用程序错误，已终止运行。",
      channel: "Application",
      computer: "PC-1",
      user_name: "User1",
    },
    {
      event_record_id: 2,
      timestamp: "2026-09-20 10:00:36.000000",
      provider_name: "MySQL",
      event_id: 100,
      level: 4,
      level_name: "信息",
      task_category: "0",
      message: null,
      channel: "Application",
      computer: "PC-1",
      user_name: null,
    },
  ],
  total: 2,
};

describe("EventTable 列模型", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // happy-dom 无 ResizeObserver：VirtualTable 挂载要测量视口
    vi.stubGlobal("ResizeObserver", vi.fn(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    })));
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_query_events") return Promise.resolve(rows);
      return Promise.reject(`unknown cmd: ${cmd}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("级别合并列：圆点图标与着色名同格，不再有独立图标列", async () => {
    render(<EventTable sessionId="s" filters={{}} onEventSelect={vi.fn()} />);
    expect(await screen.findByText("错误")).toBeTruthy();
    // 圆点图标字符（错误=✕）与级别名同处一格；「级别」表头只有一个
    expect(screen.getByText("✕")).toBeTruthy();
    expect(screen.getAllByText("级别").length).toBe(1);
  });

  it("信息列：描述 / 用户 / 计算机 渲染，空值不崩", async () => {
    render(<EventTable sessionId="s" filters={{}} onEventSelect={vi.fn()} />);
    await screen.findByText("应用程序错误，已终止运行。");
    expect(screen.getByText("User1")).toBeTruthy();
    expect(screen.getAllByText("PC-1").length).toBe(2);
    // 表头齐全（合并后的 8 列）
    for (const h of ["级别", "时间", "Provider", "EventID", "类别", "用户", "计算机", "描述"]) {
      expect(screen.getByText(h)).toBeTruthy();
    }
  });

  it("空 message 渲染为空单元格且行点击仍可用", async () => {
    const onEventSelect = vi.fn();
    render(<EventTable sessionId="s" filters={{}} onEventSelect={onEventSelect} />);
    await screen.findByText("MySQL");
    // 行点击 → 事件选中回调（event_record_id=1）
    fireEvent.click(screen.getByText("应用程序错误，已终止运行。"));
    expect(onEventSelect).toHaveBeenCalledWith(1);
  });

  it("选中行高亮：按事件身份跟随 selectedEventId，点击他行不挪高亮", async () => {
    const onEventSelect = vi.fn();
    render(
      <EventTable sessionId="s" filters={{}} onEventSelect={onEventSelect} selectedEventId={2} />,
    );
    await screen.findByText("MySQL");

    const rowOf = (text: string) =>
      screen.getByText(text).closest(".cursor-pointer") as HTMLElement;
    expect(rowOf("MySQL").className).toContain("bg-primary/15");
    expect(rowOf("应用程序错误，已终止运行。").className).not.toContain("bg-primary/15");

    // 点击未选中行：回调照发，但高亮仍按事件身份停在 record_id=2 上
    fireEvent.click(screen.getByText("应用程序错误，已终止运行。"));
    expect(onEventSelect).toHaveBeenCalledWith(1);
    expect(rowOf("MySQL").className).toContain("bg-primary/15");
  });

  it("未选中事件时无行高亮", async () => {
    render(<EventTable sessionId="s" filters={{}} onEventSelect={vi.fn()} selectedEventId={null} />);
    await screen.findByText("MySQL");

    const rowOf = (text: string) =>
      screen.getByText(text).closest(".cursor-pointer") as HTMLElement;
    expect(rowOf("MySQL").className).not.toContain("bg-primary/15");
    expect(rowOf("应用程序错误，已终止运行。").className).not.toContain("bg-primary/15");
  });
});
