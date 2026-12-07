import { render, screen, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { EvtxProgress } from "./evtx-progress";

const mockNavigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockUnlisten = vi.hoisted(() => vi.fn());
// 给 mock 一个（event, handler）签名，让 mock.calls[0][1] 拿到 handler 而非空元组
const mockListen = vi.hoisted(() =>
  vi.fn(async (_event: string, _handler: (e: unknown) => void) => mockUnlisten),
);
vi.mock("@tauri-apps/api/event", () => ({ listen: mockListen }));

describe("EvtxProgress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows initial waiting state", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    expect(screen.getByText("正在准备解析...")).toBeTruthy();
  });

/** Minimal shape of the Tauri event received by EvtxProgress */
interface EvtxProgressPayload {
  payload: { phase?: string; current: number; total: number; percent: number };
}

  it("displays progress percentage", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { current: 50, total: 100, percent: 50.0 } }));
    expect(screen.getByText(/50 \/ 100 \(50%\)/)).toBeTruthy();
  });

  it("shows processed-count display and indeterminate bar when total is 0", () => {
    // 性能优先(2026-10-03):无计数遍,parsing 阶段 total 恒 0
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { phase: "parsing", current: 120000, total: 0, percent: 0 } }));
    expect(screen.getByText(/已处理 120,000 条/)).toBeTruthy();
    // 不定态进度条(animate-pulse),而非精确百分比条
    expect(document.querySelector(".animate-pulse")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("shows preparing phase and no progress bar", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { phase: "preparing", current: 0, total: 0, percent: 0 } }));
    expect(screen.getByText(/正在准备解析（加载消息库）/)).toBeTruthy();
    expect(document.querySelector(".bg-primary")).toBeNull();
  });

  it("re-arms the 30s guard on every event (long active parses never false-positive)", () => {
    vi.useFakeTimers();
    try {
      render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
      const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;

      act(() => { vi.advanceTimersByTime(20000); }); // 20s 无事件(初始守护计时中)
      act(() => cb({ payload: { phase: "parsing", current: 1000, total: 0, percent: 0 } }));
      act(() => { vi.advanceTimersByTime(20000); }); // 距上一事件 20s → 不得超时
      expect(screen.queryByText("解析超时")).toBeNull();
      act(() => { vi.advanceTimersByTime(11000); }); // 距上一事件 31s → 超时
      expect(screen.getByText("解析超时")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires onDone on the explicit done terminal event", () => {
    // 无计数遍后 total 恒 0,完成判定必须认 done 终态(2026-10-04 回归修复)
    const onDone = vi.fn();
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" onDone={onDone} /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    // 解析中:不触发完成
    act(() => cb({ payload: { phase: "parsing", current: 2034603, total: 0, percent: 0 } }));
    expect(onDone).not.toHaveBeenCalled();
    // done 终态:触发
    act(() => cb({ payload: { phase: "done", current: 2034603, total: 2034603, percent: 100 } }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("fires onReady after the listener is registered (handshake)", async () => {
    const onReady = vi.fn();
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" onReady={onReady} /></MemoryRouter>);
    // listen mock 返回已 resolve 的 promise → 微任务后 onReady 必被调
    await Promise.resolve();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("renders progress bar", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { current: 75, total: 100, percent: 75.0 } }));
    const bar = document.querySelector(".bg-primary");
    expect(bar).toBeTruthy();
    expect((bar as HTMLElement).style.width).toBe("75%");
  });

  it("navigates on completion", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { current: 100, total: 100, percent: 100.0 } }));
    expect(mockNavigate).toHaveBeenCalledWith("/data?root=%2Ftmp%2Fout");
  });

  it("calls onDone callback when specified", () => {
    const onDone = vi.fn();
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" onDone={onDone} /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { current: 100, total: 100, percent: 100.0 } }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("navigates only once", () => {
    render(<MemoryRouter><EvtxProgress outputDir="/tmp/out" /></MemoryRouter>);
    const cb = mockListen.mock.calls[0][1] as (e: EvtxProgressPayload) => void;
    act(() => cb({ payload: { current: 100, total: 100, percent: 100.0 } }));
    act(() => cb({ payload: { current: 100, total: 100, percent: 100.0 } }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });
});
