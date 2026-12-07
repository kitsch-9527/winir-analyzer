import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { RulePickerDialog } from "./RulePickerDialog";
import { setLastRulesDir } from "~/lib/evtx-rules-dir";
import type { ScenarioRebuildReport } from "~/pipelines/evtx-analysis";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
const mockPickFile = vi.hoisted(() => vi.fn());
vi.mock("~/lib/dialog", () => ({ pickFile: mockPickFile }));

const rulesPayload = [
  {
    name: "安全事件",
    table: "security_events",
    channels: ["Security"],
    event_ids: [4624, 4625],
    file_path: "E:\\rules\\security.yml",
  },
  {
    name: "服务安装",
    table: "svc_install",
    channels: [],
    event_ids: [7045],
    file_path: "E:\\rules\\svc.yml",
  },
];

const report: ScenarioRebuildReport = {
  rules_used: ["E:\\rules\\security.yml"],
  tables: [{ name: "security_events", row_count: 1204 }],
  matched_events: 1204,
  scanned_events: 163844,
};

function openDialog(
  onApplied = vi.fn(),
  onClose = vi.fn(),
  currentRules: string[] = ["E:\\rules\\security.yml"],
  channels: string[] = [],
) {
  render(
    <RulePickerDialog
      open
      sessionId="s1"
      currentRules={currentRules}
      channels={channels}
      onApplied={onApplied}
      onClose={onClose}
    />,
  );
  return { onApplied, onClose };
}

/** 打开后自动载入上次目录（测试里预置为 E:\rules），等列表出现 */
async function openWithRules(
  onApplied = vi.fn(),
  onClose = vi.fn(),
  currentRules: string[] = ["E:\\rules\\security.yml"],
) {
  openDialog(onApplied, onClose, currentRules);
  await screen.findByText("安全事件");
  await screen.findByText("服务安装");
  return { onApplied, onClose };
}

describe("RulePickerDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockImplementation((cmd: string, args: { path?: string }) => {
      if (cmd === "list_rules") return Promise.resolve(rulesPayload);
      if (cmd === "operator_reapply_rules") return Promise.resolve(report);
      return Promise.reject(`unknown cmd: ${cmd} ${JSON.stringify(args)}`);
    });
    // 会话记忆初始为空 → 由测试先手动载入
    setLastRulesDir("E:\\rules");
  });

  it("loads rules from last dir and prechecks current rules", async () => {
    openDialog();
    await screen.findByText("安全事件");
    const check1 = (await screen.findByLabelText(/安全事件/)) as HTMLInputElement;
    expect(check1.checked).toBe(true);
    const check2 = (await screen.findByLabelText(/服务安装/)) as HTMLInputElement;
    expect(check2.checked).toBe(false);
  });

  it("apply disabled when nothing selected; enabled after checking", async () => {
    await openWithRules();
    const applyBtn = screen.getByRole("button", { name: /应用到当前库/ });
    // 只有 security.yml 被预勾选 → 可用且显示数量
    expect((applyBtn as HTMLButtonElement).disabled).toBe(false);
    expect(applyBtn.textContent).toContain("1 条规则");

    // 取消唯一勾选 → 禁用
    fireEvent.click(await screen.findByLabelText(/安全事件/));
    expect((screen.getByRole("button", { name: /应用到当前库/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("applies selected rule paths and reports rebuild", async () => {
    const { onApplied, onClose } = await openWithRules();
    fireEvent.click(screen.getByLabelText(/服务安装/));
    fireEvent.click(screen.getByText(/应用到当前库（2 条规则）/));

    await vi.waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("operator_reapply_rules", {
        sessionId: "s1",
        rulesPaths: ["E:\\rules\\security.yml", "E:\\rules\\svc.yml"],
      });
    });
    await vi.waitFor(() => {
      expect(onApplied).toHaveBeenCalledWith(report);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("dir load error is surfaced inline", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "list_rules") return Promise.reject("规则目录不存在: E:\\rules");
      return Promise.reject(`unknown cmd: ${cmd}`);
    });
    openDialog();
    expect(await screen.findByText(/规则目录不存在/)).toBeTruthy();
  });

  it("Esc closes (unless applying)", async () => {
    const { onClose } = openDialog();
    await screen.findByText("安全事件");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("浏览… opens native directory picker, fills path and auto-loads", async () => {
    mockPickFile.mockResolvedValue("D:\\yml-rules");
    openDialog(vi.fn(), vi.fn(), []);
    // 打开时自动载入的是上次目录 E:\rules；点浏览换成 D:\yml-rules
    await screen.findByText("安全事件");
    fireEvent.click(screen.getByText("浏览…"));
    expect(mockPickFile).toHaveBeenCalledWith({ directory: true });
    // 目录输入框被回填（等 React 状态更新）
    await vi.waitFor(() => {
      const dirInput = screen.getByPlaceholderText(/可手动输入或点「浏览」选择/) as HTMLInputElement;
      expect(dirInput.value).toBe("D:\\yml-rules");
    });
    // list_rules 以新目录再拉一次
    await vi.waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("list_rules", { rulesDir: "D:\\yml-rules" });
    });
    // 载入数量提示（currentRules=[] → 预勾选 0）
    expect(await screen.findByText(/已载入 2 条规则，已勾选 0 条/)).toBeTruthy();
  });

  it("浏览… 在非 Tauri 环境（选择器抛错）静默不崩", async () => {
    mockPickFile.mockRejectedValue(new Error("no tauri"));
    await openWithRules();
    fireEvent.click(screen.getByText("浏览…"));
    await vi.waitFor(() => expect(mockPickFile).toHaveBeenCalled());
    // 目录输入框保持原值
    const dirInput = screen.getByPlaceholderText(/可手动输入或点「浏览」选择/) as HTMLInputElement;
    expect(dirInput.value).toBe("E:\\rules");
  });

  it("无生效规则时按 EVTX 通道预勾选，匹配规则排序靠前并带标识", async () => {
    // currentRules=[] → 预设走 channels 匹配：Security 通道 → 只有 security.yml
    openDialog(vi.fn(), vi.fn(), [], ["Security", "System"]);
    await screen.findByText("安全事件");
    const sec = (await screen.findByLabelText(/安全事件/)) as HTMLInputElement;
    const svc = (await screen.findByLabelText(/服务安装/)) as HTMLInputElement;
    expect(sec.checked).toBe(true);
    expect(svc.checked).toBe(false);
    // 排序：匹配的「安全事件」在「服务安装」之前（原序相反）
    const items = screen.getAllByLabelText(/安全事件|服务安装/);
    expect(items.indexOf(sec)).toBeLessThan(items.indexOf(svc));
    // 匹配标识
    expect(screen.getByText("✓ 通道匹配")).toBeTruthy();
    // 数量提示含排序说明
    expect(screen.getByText(/通道匹配的规则排在前面/)).toBeTruthy();
  });

  it("有生效规则时以生效规则预勾选，通道不参与", async () => {
    openDialog(vi.fn(), vi.fn(), ["E:\\rules\\svc.yml"], ["Security"]);
    await screen.findByText("安全事件");
    expect(((await screen.findByLabelText(/安全事件/)) as HTMLInputElement).checked).toBe(false);
    expect(((await screen.findByLabelText(/服务安装/)) as HTMLInputElement).checked).toBe(true);
  });
});
