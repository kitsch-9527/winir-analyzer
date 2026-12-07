import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ProcessViewRenderer } from "./index";
import { detailPid, isDetailMember } from "~/pipelines/process";
import type { ProcessEvidence, ReportSource } from "~/lib/report";

// ── Mock pipeline（C4：组件不直接 invoke；测试也只 mock 管线层）──

const mockLoadProcessEvidence = vi.fn();
vi.mock("~/pipelines/process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/pipelines/process")>();
  return {
    ...actual,
    loadProcessEvidence: (...args: unknown[]) => mockLoadProcessEvidence(...args),
  };
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  // happy-dom 无 ResizeObserver（VirtualTable 需要）
  vi.stubGlobal(
    "ResizeObserver",
    vi.fn(() => ({ observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function src(overrides: Partial<ReportSource> = {}): ReportSource {
  return {
    path: "proc",
    module: "process-list",
    label: "进程证据",
    render: "process-view",
    group: "Processes",
    files: [
      { path: "proc/processes.csv", size: 1024, render: "csv-table" },
      { path: "proc/proc_detail/4248.json", size: 2048, render: "json-table" },
      { path: "proc/proc_detail/900.json", size: 512, render: "json-table" },
    ],
    badge: 0,
    duration: 0,
    summary: null,
    error: null,
    ...overrides,
  };
}

function evidence(overrides: Partial<ProcessEvidence> = {}): ProcessEvidence {
  return {
    processes: [
      {
        pid: 4248,
        name: "notepad.exe",
        ppid: 1200,
        path: "C:\\Windows\\notepad.exe",
        command_line: '"C:\\Windows\\notepad.exe" /f, D:\\a.txt',
        is_detail: true,
        is_dump: false,
      },
      {
        pid: 900,
        name: "svchost.exe",
        ppid: 700,
        path: "C:\\Windows\\svchost.exe",
        command_line: "svchost.exe -k netsvcs",
        is_detail: true,
        is_dump: true,
      },
    ],
    details: {
      4248: {
        pid: 4248,
        name: "notepad.exe",
        path: "C:\\Windows\\notepad.exe",
        command_line: '"C:\\Windows\\notepad.exe" /f, D:\\a.txt',
        threads: [{ tid: 1, state: "Running" }],
        handles: [{ type: "File", name: "a.txt" }],
        open_files: ["C:\\a.txt"],
        network: [{ protocol: "TCP", local: "0.0.0.0:80", remote: "", state: "Listen" }],
        env: ["PATH=C:\\"],
        protection: { type: "None" },
        memory_summary: { commit_mb: 12, private_exec: [] },
      },
      900: { pid: 900, name: "svchost.exe", threads: [] },
    },
    detail_members: 2,
    detail_loaded: 2,
    ...overrides,
  };
}

describe("process-view · 判据（与 Rust 侧同源）", () => {
  it("isDetailMember 只认 proc_detail/<pid>.json", () => {
    expect(isDetailMember("proc/proc_detail/4248.json")).toBe(true);
    expect(isDetailMember("proc\\proc_detail\\4248.json")).toBe(true);
    // proc_modules 同形但语义不同——不能混
    expect(isDetailMember("proc/proc_modules/4248.json")).toBe(false);
    expect(isDetailMember("proc/proc_detail/notapid.json")).toBe(false);
    expect(isDetailMember("proc/processes.csv")).toBe(false);
  });

  it("detailPid 解出 pid；非法返回 null", () => {
    expect(detailPid("proc/proc_detail/4248.json")).toBe(4248);
    expect(detailPid("proc/proc_modules/4248.json")).toBeNull();
    expect(detailPid("proc/processes.csv")).toBeNull();
  });
});

describe("process-view · 取数与显形", () => {
  it("只把 proc_detail/*.json 作为详情成员传给管线，并挑出清单路径", async () => {
    mockLoadProcessEvidence.mockResolvedValue(evidence());
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    await waitFor(() => expect(mockLoadProcessEvidence).toHaveBeenCalled());
    const [root, listPath, detailPaths] = mockLoadProcessEvidence.mock.calls[0] as [
      string,
      string | null,
      string[],
    ];
    expect(root).toBe("/root");
    expect(listPath).toBe("proc/processes.csv");
    expect(detailPaths).toEqual(["proc/proc_detail/4248.json", "proc/proc_detail/900.json"]);
  });

  it("头部显示进程数 / 详情数 / 主从标记", async () => {
    mockLoadProcessEvidence.mockResolvedValue(evidence());
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    expect(await screen.findByText("🔗 进程证据（主从联动）")).toBeTruthy();
    expect(screen.getByText("2 个进程")).toBeTruthy();
    expect(screen.getByText("2 份详情")).toBeTruthy();
  });

  it("声明详情数 > 实载入数 → 显形标注缺口（不静默）", async () => {
    mockLoadProcessEvidence.mockResolvedValue(
      evidence({ detail_members: 5, detail_loaded: 2 }),
    );
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    expect(await screen.findByText(/声明 5 份，缺 3 份/)).toBeTruthy();
  });

  it("详情完整时不显示缺口告警", async () => {
    mockLoadProcessEvidence.mockResolvedValue(evidence());
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    await screen.findByText("🔗 进程证据（主从联动）");
    expect(screen.queryByText(/缺 \d+ 份/)).toBeNull();
  });

  it("无清单时给出空态（仍不崩）", async () => {
    mockLoadProcessEvidence.mockResolvedValue(
      evidence({ processes: [], details: {}, detail_members: 0, detail_loaded: 0 }),
    );
    render(<ProcessViewRenderer source={src({ files: [] })} reportRoot="/root" />);
    expect(await screen.findByText(/本包无进程清单/)).toBeTruthy();
  });

  it("管线失败 → 错误横幅（不是空白页）", async () => {
    mockLoadProcessEvidence.mockRejectedValue(new Error("读取成员失败"));
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    expect(await screen.findByText(/读取成员失败/)).toBeTruthy();
  });
});

describe("process-view · 详情分节（tolerant：有哪个渲染哪个）", () => {
  it("默认选中首个有详情的进程并渲染分节", async () => {
    mockLoadProcessEvidence.mockResolvedValue(evidence());
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    // 默认选 4248 → 身份行 + 各分节标题
    expect(await screen.findByText("PID 4248")).toBeTruthy();
    for (const label of ["线程", "句柄", "打开的文件", "网络连接", "环境变量", "保护级别", "内存摘要"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // 元素形状不锁：对象数组按「首行的键」出列
    expect(screen.getAllByText("tid")).toHaveLength(1); // threads
    // state 同时出现在 threads 与 network 两个分节 → 至少两处
    expect(screen.getAllByText("state").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("protocol")).toBeTruthy(); // network
    // 字符串数组直列
    expect(screen.getByText("C:\\a.txt")).toBeTruthy();
  });

  it("详情缺某分节 → 该分节不渲染（其余照常）", async () => {
    mockLoadProcessEvidence.mockResolvedValue(evidence());
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    await screen.findByText("PID 4248");
    // 4248 的 network 存在 → 渲染；windows 缺失 → 不渲染
    expect(screen.getByText("网络连接")).toBeTruthy();
    expect(screen.queryByText("窗口")).toBeNull();
  });

  it("选中无详情的进程 → 明确提示而非空白", async () => {
    mockLoadProcessEvidence.mockResolvedValue(
      evidence({
        details: { 900: { pid: 900, name: "svchost.exe" } },
        processes: [
          {
            pid: 900,
            name: "svchost.exe",
            ppid: 700,
            path: "",
            command_line: "",
            is_detail: false,
            is_dump: false,
          },
        ],
      }),
    );
    render(<ProcessViewRenderer source={src()} reportRoot="/root" />);
    // 无 is_detail 行 → 不默认选中 → 显示引导语
    expect(await screen.findByText(/点击左侧任一进程查看详情/)).toBeTruthy();
  });
});
