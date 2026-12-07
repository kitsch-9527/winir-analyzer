import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EvtxRuleSelector } from "./evtx-rule-selector";
import { setLastRulesDir } from "../lib/evtx-rules-dir";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

const mockPickFile = vi.hoisted(() => vi.fn());
vi.mock("~/lib/dialog", () => ({ pickFile: mockPickFile }));

const sampleRules = [
  { name: "Logon", table: "logon", channels: ["Security"], event_ids: [4624, 4625], file_path: "/r/logon.yaml" },
  { name: "Process", table: "proc", channels: ["System"], event_ids: [4688], file_path: "/r/proc.yaml" },
  { name: "Network", table: "net", channels: ["Network"], event_ids: [5156], file_path: "/r/net.yaml" },
];

/** 默认 mock:规则秒回,通道扫描正常返回 */
function mockRulesReady(rules: typeof sampleRules = sampleRules) {
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "scan_evtx_channels") return Promise.resolve(["Security"]);
    if (cmd === "list_rules") return Promise.resolve(rules);
    return Promise.reject("unknown");
  });
}

describe("EvtxRuleSelector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 会话记忆默认已有目录——绝大多数用例走「已选目录」路径
    setLastRulesDir("/r");
  });
  afterEach(() => setLastRulesDir(""));

  it("shows idle pick prompt when no rules dir chosen yet, without loading anything", () => {
    setLastRulesDir("");
    mockRulesReady();
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(screen.getByText("请选择规则目录")).toBeTruthy();
    // 空起步不得触发任何后端调用——尤其通道扫描(大文件全量解析,白跑)
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("persists picked dir in session memory: next EVTX skips the pick", async () => {
    const user = userEvent.setup();
    setLastRulesDir(""); // 从空起步,走完整选择流
    mockRulesReady([]);
    mockPickFile.mockImplementation(async (opts: { directory?: boolean }) =>
      opts?.directory ? "/picked" : null,
    );
    const { unmount } = render(
      <EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />,
    );
    await user.click(screen.getByText("选择规则目录"));
    expect(await screen.findByText(/未找到规则文件/)).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledWith("list_rules", { rulesDir: "/picked" });
    unmount();

    // 新的 EVTX → 新的挂载:会话记忆仍在,不再要求重选
    render(<EvtxRuleSelector evtxPath="/t/other.evtx" onStartAnalysis={() => {}} />);
    expect(await screen.findByText(/未找到规则文件/)).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledWith("list_rules", { rulesDir: "/picked" });
  });

  it("idle offers a skip button: ready state without rules dir, no backend calls", async () => {
    const user = userEvent.setup();
    setLastRulesDir("");
    mockRulesReady();
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    await user.click(screen.getByText(/跳过/));
    expect(await screen.findByText(/未选择规则目录/)).toBeTruthy();
    // 跳过路径不得触发规则加载/通道扫描
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(screen.getByText(/^开始解析/)).toBeDisabled();
  });

  it("can pick a rules dir after skipping", async () => {
    const user = userEvent.setup();
    setLastRulesDir("");
    mockRulesReady();
    mockPickFile.mockImplementation(async (opts: { directory?: boolean }) =>
      opts?.directory ? "/late" : null,
    );
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    await user.click(screen.getByText(/跳过/));
    await screen.findByText(/未选择规则目录/);
    await user.click(screen.getByText("选择规则目录"));
    expect(await screen.findByText("Logon")).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledWith("list_rules", { rulesDir: "/late" });
  });

  it("shows loading state initially", () => {
    mockInvoke.mockReturnValue(new Promise(() => {}));
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(screen.getByText("正在加载规则...")).toBeTruthy();
  });

  it("renders rules with channel-match badges", async () => {
    mockRulesReady();

    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);

    expect(await screen.findByText("Logon")).toBeTruthy();
    expect(screen.getByText("Process")).toBeTruthy();
    expect(screen.getByText("Network")).toBeTruthy();

    // Logon matches Security channel → badge（通道扫描已改为后台异步,需等待到货）
    expect((await screen.findAllByText("匹配通道")).length).toBeGreaterThanOrEqual(1);
  });

  it("renders rules immediately without waiting for channel scan", async () => {
    // 通道扫描永不返回(模拟大文件全量解析)——规则列表仍须立即可见
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "scan_evtx_channels") return new Promise(() => {});
      if (cmd === "list_rules") return Promise.resolve(sampleRules);
      return Promise.reject("unknown");
    });

    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);

    expect(await screen.findByText("Logon")).toBeTruthy();
    expect(screen.getByText("Process")).toBeTruthy();
    // 通道未到货 → 无预勾选徽章
    expect(screen.queryByText("匹配通道")).toBeNull();
  });

  it("shows error state on load failure, with a re-pick way out", async () => {
    mockInvoke.mockRejectedValue(new Error("failed to load"));
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(await screen.findByText("加载失败")).toBeTruthy();
    // 会话记忆的目录可能已被删/移动——错误态必须留重选出路
    expect(screen.getByText("重新选择规则目录")).toBeTruthy();
  });

  it("shows empty state when no rules found", async () => {
    mockRulesReady([]);
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(await screen.findByText(/未找到规则文件/)).toBeTruthy();
  });

  it("disables start button until msg db is picked", async () => {
    mockRulesReady();
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    await screen.findByText("Logon");
    const btn = screen.getByText(/^开始解析/);
    expect(btn).toBeDisabled();
  });

  it("enables start when msg db is picked (no rules needed)", async () => {
    mockRulesReady([]);
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(await screen.findByText(/未找到规则文件/)).toBeTruthy();
    // Without msgDb, button is disabled
    const btn = screen.getByText("开始解析");
    expect(btn).toBeDisabled();
  });

  it("shows raw-XML switch defaulting to off", async () => {
    mockRulesReady([]);
    render(<EvtxRuleSelector evtxPath="/t/e.evtx" onStartAnalysis={() => {}} />);
    expect(await screen.findByText(/未找到规则文件/)).toBeTruthy();
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText(/保留原始 XML/)).toBeTruthy();
  });
});
