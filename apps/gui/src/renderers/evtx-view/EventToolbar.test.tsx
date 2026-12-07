import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { EventToolbar } from "./EventToolbar";

function renderToolbar(channels: string[] = [], onApplyPreset = vi.fn()) {
  render(
    <EventToolbar
      fileName="system.evtx"
      totalEvents={100}
      view="table"
      onViewChange={vi.fn()}
      onReanalyze={vi.fn()}
      searchValue=""
      onSearchChange={vi.fn()}
      onSearchCommit={vi.fn()}
      searchMode="OR"
      onSearchModeToggle={vi.fn()}
      activeFilterCount={0}
      onOpenFilter={vi.fn()}
      onApplyPreset={onApplyPreset}
      channels={channels}
    />,
  );
  return { onApplyPreset };
}

describe("EventToolbar 预设菜单", () => {
  it("分组显示：场景规则 8 条 + 快速搜索 5 条", async () => {
    renderToolbar();
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    expect(await screen.findByText(/场景规则/)).toBeTruthy();
    expect(screen.getByText("🛡 安全审计")).toBeTruthy();
    expect(screen.getByText("💽 磁盘异常")).toBeTruthy();
    expect(screen.getByText("🗄 SQL Server 审计")).toBeTruthy();
    expect(screen.getByText("快速搜索")).toBeTruthy();
    expect(screen.getByText("🔴 系统错误（Kernel-Power 41 + 6008）")).toBeTruthy();
    // web.yaml 无事件 ID 不收编
    expect(screen.queryByText(/Web 服务/)).toBeNull();
    // 账户登录预设（含 EventData 字段筛选）
    expect(screen.getByText(/账户登录/)).toBeTruthy();
  });

  it("账户登录预设：Security 通道匹配，应用写入 ID + LogonType EAV 字段筛选", async () => {
    const { onApplyPreset } = renderToolbar(["Security"]);
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    fireEvent.click(await screen.findByText(/账户登录/));
    expect(onApplyPreset).toHaveBeenCalledWith({
      search_mode: "OR",
      channel: "Security",
      event_ids: "4624,4625",
      event_data_fields: [
        { field: "LogonType", values: ["2", "4", "10", "11", "12"] },
      ],
    });
  });

  it("磁盘异常预设：System 通道匹配，应用写入磁盘事件 ID 集合", async () => {
    const { onApplyPreset } = renderToolbar(["System"]);
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    fireEvent.click(await screen.findByText("💽 磁盘异常"));
    expect(onApplyPreset).toHaveBeenCalledWith({
      search_mode: "OR",
      event_ids: "7,11,50,51,55,129,153",
    });
  });

  it("按 channels 匹配显示：命中的排前并带 ✓ 通道标识", async () => {
    // PowerShell 通道 → PowerShell 活动匹配（其余不匹配）
    renderToolbar(["Microsoft-Windows-PowerShell/Operational"]);
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    await screen.findByText(/场景规则/);
    const ps = screen.getByText("📜 PowerShell 活动");
    const sec = screen.getByText("🛡 安全审计");
    // DOM 顺序：PowerShell 在安全审计之前（原序相反）
    expect(ps.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // ✓ 标识只出现一次（仅 PowerShell 活动匹配）
    expect(screen.getAllByText("✓ 通道").length).toBe(1);
  });

  it("应用场景规则预设 → event_ids 进 filters（chips 可显示）", async () => {
    const { onApplyPreset } = renderToolbar(["Security"]);
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    fireEvent.click(await screen.findByText("🛡 安全审计"));
    expect(onApplyPreset).toHaveBeenCalledWith({
      search_mode: "OR",
      event_ids: "4624,4625,4648,4672,4720,4728,4732,4776,1102",
    });
  });

  it("无通道信息时按原序显示、无标识", async () => {
    renderToolbar([]);
    fireEvent.pointerDown(screen.getByText("⚡ 预设"));
    await screen.findByText("🛡 安全审计");
    expect(screen.queryByText("✓ 通道")).toBeNull();
  });
});
