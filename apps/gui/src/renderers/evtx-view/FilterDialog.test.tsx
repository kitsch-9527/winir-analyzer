import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { FilterDialog } from "./FilterDialog";
import type { EventsFilters } from "~/pipelines/evtx-analysis";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

const optionsPayload = {
  channels: [{ value: "Security", count: 10 }],
  providers: [
    { value: "Kernel-Power", count: 5 },
    { value: "SCM", count: 3 },
  ],
  task_categories: [{ value: "登录", count: 4 }],
  keywords: [{ value: "审核成功", count: 2 }],
  users: [{ value: "SYSTEM", count: 9 }],
  computers: [{ value: "PC-1", count: 7 }],
};

function openDialog(
  filters: EventsFilters = {},
  onApply = vi.fn(),
  onClose = vi.fn(),
  sessionId = "s1",
) {
  render(
    <FilterDialog
      open
      fileName="Setup.evtx"
      filters={filters}
      sessionId={sessionId}
      onApply={onApply}
      onClose={onClose}
    />,
  );
  return { onApply, onClose };
}

function eventIdInput(): HTMLInputElement {
  return screen.getByLabelText("事件 ID 筛选") as HTMLInputElement;
}

describe("FilterDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "operator_filter_options") return Promise.resolve(optionsPayload);
      return Promise.reject(`unknown cmd: ${cmd}`);
    });
  });

  it("renders all 9 parameter groups + XML tab placeholder disabled", () => {
    openDialog();
    for (const label of ["记录时间:", "事件级别:", "事件日志:", "事件来源:", "事件 ID:", "任务类别:", "关键字:", "用户:", "计算机:"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText("XML")).toBeTruthy();
    expect(screen.getByTitle("即将支持")).toBeTruthy();
  });

  it("validates event ID syntax and blocks apply with inline error", () => {
    const { onApply } = openDialog();
    fireEvent.change(eventIdInput(), { target: { value: "8233-" } });
    fireEvent.click(screen.getByText("确定"));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByText(/范围两端必填/)).toBeTruthy();
  });

  it("applies a valid spec and preserves toolbar search fields", () => {
    const { onApply, onClose } = openDialog({ search_text: "4625", search_mode: "AND" });
    fireEvent.change(eventIdInput(), { target: { value: "1,3,5-99,-76" } });
    fireEvent.click(screen.getByText("确定"));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0][0] as EventsFilters;
    expect(applied.event_ids).toBe("1,3,5-99,-76");
    expect(applied.levels).toBeUndefined();
    expect(applied.search_text).toBe("4625");
    expect(applied.search_mode).toBe("AND");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("toggling a level checkbox lands in applied filters", () => {
    const { onApply } = openDialog();
    fireEvent.click(screen.getByText("错误"));
    fireEvent.click(screen.getByText("警告"));
    fireEvent.click(screen.getByText("确定"));
    const applied = onApply.mock.calls[0][0] as EventsFilters;
    expect(applied.levels).toEqual([2, 3]);
  });

  it("清除(A) resets form without closing; Esc closes", () => {
    const { onClose } = openDialog({ event_ids: "41" });
    expect(eventIdInput().value).toBe("41");
    fireEvent.click(screen.getByText("清除(A)"));
    expect(eventIdInput().value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("dropdown options fetched once per session (cache), suggestions on focus", async () => {
    // 用独立 sessionId：模块级缓存跨用例共享，避免其它用例预热 s1
    openDialog({}, vi.fn(), vi.fn(), "s-cache");
    // ComboSelect 聚焦后展示候选（先等下拉取值就绪、placeholder 从「加载中…」就位）
    fireEvent.focus(await screen.findByPlaceholderText("<所有来源>"));
    expect(await screen.findByText("Kernel-Power")).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("operator_filter_options", { sessionId: "s-cache" });

    // 卸载后同会话再打开 → 走缓存，不再发起第二次请求
    const second = render(
      <FilterDialog
        open
        fileName="Setup.evtx"
        filters={{}}
        sessionId="s-cache"
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.focus(screen.getByPlaceholderText("<所有来源>"));
    expect(await screen.findByText("Kernel-Power")).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    second.unmount();
  });
});
