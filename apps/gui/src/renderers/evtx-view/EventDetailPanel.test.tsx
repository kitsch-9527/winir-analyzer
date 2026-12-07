import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventDetailPanel } from "./EventDetailPanel";
import type { EventDetail } from "~/pipelines/evtx-analysis";

const writeText = vi.fn(() => Promise.resolve());

const baseDetail: EventDetail = {
  event_record_id: 748238,
  timestamp: "2026-07-21 13:55:44.823261",
  provider_name: "Microsoft-Windows-Security-SPP",
  provider_guid: "{e23b4ea6}",
  event_id: 8198,
  level: 2,
  level_name: "错误",
  severity: null,
  task_category: "0",
  opcode: null,
  keywords: "0x80000000000000",
  keywords_name: "经典",
  channel: "Application",
  computer: "DESKTOP-ABC123",
  process_id: 2924,
  thread_id: 5004,
  user_name: "SYSTEM",
  user_sid: null,
  activity_id: null,
  related_activity_id: null,
  message: "许可激活(sppsvc.exe)失败，返回以下错误代码: hr=0x8007007B",
  event_data: '{"RuleId":"eeba1977","Action":"AutoActivate"}',
  raw_xml: '<Event xmlns="x"><System><EventID>8198</EventID></System></Event>',
};

describe("EventDetailPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
  });

  it("shows empty hint when no detail selected", () => {
    render(
      <EventDetailPanel detail={null} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    expect(screen.getByText("选择一条事件查看详情")).toBeTruthy();
  });

  it("常规 tab: header attrs + message + EventData key-value rows, no 异常提示", () => {
    render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    expect(screen.getByText("Microsoft-Windows-Security-SPP")).toBeTruthy();
    expect(screen.getByText(/hr=0x8007007B/)).toBeTruthy();
    // EventData 扁平对象 → 键值表
    expect(screen.getByText("RuleId")).toBeTruthy();
    expect(screen.getByText("eeba1977")).toBeTruthy();
    // 旧版冗余行已删除
    expect(screen.queryByText("异常提示")).toBeNull();
    // 无重复「描述」标签行（消息块独立展示）
    expect(screen.queryByText(/^描述$/)).toBeNull();
  });

  it("message copy button writes clipboard", async () => {
    render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("⧉ 复制"));
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(baseDetail.message),
    );
  });

  it("EventData value click copies the value", async () => {
    render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("AutoActivate"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("AutoActivate"));
    expect(await screen.findByText("✓ 已复制")).toBeTruthy();
  });

  it("详细信息 → 友好视图: groups shown, no message duplication", () => {
    render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("⚙ 详细信息"));
    expect(screen.getByText("事件详情")).toBeTruthy();
    expect(screen.getByText("系统")).toBeTruthy();
    expect(screen.getByText(/0xb6c/)).toBeTruthy();
    // 描述已归属「常规」页，不在友好视图重复
    expect(screen.queryByText(/hr=0x8007007B/)).toBeNull();
  });

  it("详细信息 → XML 视图: renders highlighted code view with line numbers", () => {
    render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("⚙ 详细信息"));
    fireEvent.click(screen.getByText("XML 视图"));
    expect(screen.getByText(/raw_xml · 5 行/)).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("XML 视图降级: raw_xml 缺失时提示重新分析并回退 EventData JSON", () => {
    const noXml: EventDetail = { ...baseDetail, raw_xml: null };
    render(
      <EventDetailPanel detail={noXml} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("⚙ 详细信息"));
    fireEvent.click(screen.getByText("XML 视图"));
    expect(screen.getByText(/重新分析并勾选「包含原始 XML」/)).toBeTruthy();
    // EventData JSON 仍可查看
    expect(screen.getByText(/"RuleId"/)).toBeTruthy();
  });

  it("收起: body hidden, button flips to 展开, toggle callback fires", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={false} onToggleCollapse={onToggle} />,
    );
    expect(screen.getByText(/hr=0x8007007B/)).toBeTruthy();
    fireEvent.click(screen.getByText("▴ 收起"));
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <EventDetailPanel detail={baseDetail} loading={false} collapsed={true} onToggleCollapse={onToggle} />,
    );
    expect(screen.queryByText(/hr=0x8007007B/)).toBeNull();
    expect(screen.getByText("▾ 展开")).toBeTruthy();
    // 页签栏仍可见（Record ID）
    expect(screen.getByText(/Record ID 748238 · Application/)).toBeTruthy();
  });

  it("非扁平 event_data: 常规页降级为高亮 JSON 块", () => {
    const arrDetail: EventDetail = {
      ...baseDetail,
      event_data: '[{"k":1},{"k":2}]',
    };
    render(
      <EventDetailPanel detail={arrDetail} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    // 无键值表（没有 Action 单元格），只有 JSON 块
    expect(screen.queryByText("Action")).toBeNull();
    expect(screen.getByText(/"k"/)).toBeTruthy();
  });

  it("经典 event_data（Data.#text 复合形态）: 拆行展示,不再 [object Object]", () => {
    // 截图 bug 实录：Security-SPP 902 落库为 {"Data":{"#text":[...]},"Binary":null}
    const classic: EventDetail = {
      ...baseDetail,
      event_data: '{"Data":{"#text":["6.3.9600.16497","900"]},"Binary":null}',
    };
    render(
      <EventDetailPanel detail={classic} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    // 未命名 Data 值逐行展示（两行,标签都是 Data）
    expect(screen.getByText("6.3.9600.16497")).toBeTruthy();
    expect(screen.getByText("900")).toBeTruthy();
    expect(screen.getAllByText("Data").length).toBe(2);
    // Binary=null → 空串,不是 "null" 也不是 [object Object]
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it("经典 event_data（0.8 数组命名形态）: #attributes.Name 作键、$ 作值", () => {
    const oldFormat: EventDetail = {
      ...baseDetail,
      event_data:
        '{"Data":[{"#attributes":{"Name":"Param1"},"$":"val1"},{"#attributes":{"Name":"Param2"},"$":"val2"}],"Binary":null}',
    };
    render(
      <EventDetailPanel detail={oldFormat} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    expect(screen.getByText("Param1")).toBeTruthy();
    expect(screen.getByText("val1")).toBeTruthy();
    expect(screen.getByText("Param2")).toBeTruthy();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it("嵌套残值 JSON 化展示,#attributes 包装键不上屏", () => {
    const nested: EventDetail = {
      ...baseDetail,
      event_data: '{"#attributes":{"xmlns":"x"},"A":{"x":1},"B":[1,2]}',
    };
    render(
      <EventDetailPanel detail={nested} loading={false} collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    expect(screen.getByText('{"x":1}')).toBeTruthy();
    expect(screen.getByText("[1,2]")).toBeTruthy();
    expect(screen.queryByText("#attributes")).toBeNull();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });
});
