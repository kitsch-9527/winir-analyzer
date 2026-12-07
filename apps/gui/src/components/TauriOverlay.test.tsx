import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { TauriOverlay } from "./TauriOverlay";
// 预加载：TauriOverlay 对工具表用的是动态 import（避免把 9 个渲染器拽进首页首屏 chunk）。
// 这里静态 import 一次把模块图预热，测试里的 await import 才会立刻命中缓存——
// 否则在全量跑（模块收集可达 70s）时它可能超过 waitFor 的默认 1s，把断言变成 flaky。
import { toolIdForPath } from "~/routes/tools/tool-definitions";

// Mock navigate
const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// ── 原生拖拽 ──
// 把 onDragDropEvent 的 handler 抓出来，测试里手动投递事件。
// 旧测试用 fireEvent.drop 手搓 dataTransfer —— 那个数据源在 Tauri 里根本不存在
// （dragDropEnabled=true 时 Windows 上 DOM 收不到文件拖放），属假绿。
// 取证见 docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md §0.3。
const { mockInvoke, dropHandlers } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  dropHandlers: [] as Array<(event: unknown) => void>,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke, isTauri: () => true }));
// 提升检测单独打桩：否则 is_elevated 会混进 mockInvoke 的调用记录，污染 load_archive 的断言
const { mockIsElevated } = vi.hoisted(() => ({ mockIsElevated: vi.fn(async () => false) }));
vi.mock("~/lib/host-env", () => ({ isElevated: () => mockIsElevated() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: (event: unknown) => void) => {
      dropHandlers.push(handler);
      return () => {};
    },
  }),
}));

async function mount() {
  render(
    <MemoryRouter>
      <TauriOverlay />
    </MemoryRouter>,
  );
  await waitFor(() => expect(dropHandlers.length).toBeGreaterThan(0));
}

function drop(paths: string[]) {
  act(() => {
    for (const h of dropHandlers) {
      h({ payload: { type: "drop", paths, position: { x: 0, y: 0 } } });
    }
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  dropHandlers.length = 0;
  mockInvoke.mockResolvedValue("/tmp/extracted-report");
  mockIsElevated.mockResolvedValue(false);
});

// 拖入分流表：认领表在渲染器注册表（memberRendererForPath），这里只锁宿主用到的那几个入口
describe("toolIdForPath（拖入分流）", () => {
  it("有渲染器认领的扩展名 → 对应工具 id", () => {
    expect(toolIdForPath("/tmp/a.log")).toBe("text");
    expect(toolIdForPath("C:\\data\\applog.db")).toBe("sqlite");
    expect(toolIdForPath("/x/a.csv")).toBe("csv");
  });

  it("归档 / 无扩展名 → undefined（改走 load_archive，可能是目录）", () => {
    expect(toolIdForPath("/x/report.zip")).toBeUndefined();
    expect(toolIdForPath("/x/backup-root")).toBeUndefined();
    expect(toolIdForPath("F:\\dump\\2026-09-20")).toBeUndefined();
  });
});

describe("TauriOverlay", () => {
  it("renders drag-drop prompt when idle", async () => {
    await mount();
    expect(screen.getByText("Drop report archive to analyze")).toBeTruthy();
  });

  it("renders select file and select directory buttons", async () => {
    await mount();
    expect(screen.getByText(/Select File/i)).toBeTruthy();
    expect(screen.getByText(/Select Directory/i)).toBeTruthy();
  });

  // ── 拖入归档/目录（原生事件）──

  it("navigates to data page when an archive is dropped", async () => {
    await mount();

    drop(["/tmp/test-report.zip"]);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("load_archive", { path: "/tmp/test-report.zip" });
    });
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.stringContaining("/data?root="),
    );
  });

  it("treats an extension-less path as a directory and loads it as an archive root", async () => {
    await mount();

    drop(["/tmp/report-root"]);

    await waitFor(
      () => {
        expect(mockInvoke).toHaveBeenCalledWith("load_archive", { path: "/tmp/report-root" });
      },
      { timeout: 5000 },
    );
  });

  // ── 拖入单文件 → 分流到对应工具页 ──

  it("routes a dropped .log to the text tool page with the absolute path", async () => {
    await mount();

    drop(["/tmp/a.log"]);

    await waitFor(
      () => {
        expect(mockNavigate).toHaveBeenCalledWith("/tools/text?path=%2Ftmp%2Fa.log");
      },
      { timeout: 5000 },
    );
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("routes a dropped .db to the sqlite tool page (R1: 按入口而非扩展名)", async () => {
    await mount();

    drop(["C:\\data\\applog.db"]);

    await waitFor(
      () => {
        expect(mockNavigate).toHaveBeenCalledWith("/tools/sqlite?path=C%3A%5Cdata%5Capplog.db");
      },
      { timeout: 5000 },
    );
  });

  // ── 拒绝路径 ──

  it("rejects multi-file drops without loading anything", async () => {
    await mount();

    drop(["/tmp/a.zip", "/tmp/b.zip"]);

    await waitFor(() => {
      expect(screen.getByText("一次只能拖入一个文件或文件夹")).toBeTruthy();
    });
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("rejects .7z / .rar with an explicit message (后端只支持 zip)", async () => {
    await mount();

    drop(["/tmp/archive.7z"]);

    await waitFor(() => {
      expect(screen.getByText("当前仅支持 .zip 归档（.7z / .rar 尚未支持）")).toBeTruthy();
    });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  // ── 管理员运行（UIPI）时的提示 ──

  it("以管理员运行时给出 UIPI 提示（拖拽被系统拦掉，不是用户没拖）", async () => {
    mockIsElevated.mockResolvedValue(true);
    await mount();

    expect(await screen.findByTestId("elevation-notice")).toBeTruthy();
    expect(screen.getByTestId("elevation-notice").textContent).toContain("UIPI");
  });

  it("非管理员运行时不出现该提示", async () => {
    await mount();
    await waitFor(() => expect(mockIsElevated).toHaveBeenCalled());
    expect(screen.queryByTestId("elevation-notice")).toBeNull();
  });

  // ── 工具区入口 ──

  it("renders tools entry block with icon", async () => {
    await mount();
    const entry = screen.getByTestId("tools-entry");
    expect(entry).toBeTruthy();
    expect(screen.getByText(/独立分析工具区/i)).toBeTruthy();
    expect(entry.querySelector("svg")).toBeTruthy();
  });

  it("navigates to tools page when entry clicked", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("tools-entry"));
    expect(mockNavigate).toHaveBeenCalledWith("/tools");
  });
});
