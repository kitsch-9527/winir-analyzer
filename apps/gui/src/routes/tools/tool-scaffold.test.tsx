// ── 工具区:通用脚手架测试 ──
// 验证"选文件 / 拖入文件 → 文件身份写进 URL → 合成 ReportSource → 挂渲染器"的骨架行为；
// resolveRenderer 打桩，不做真实渲染器挂载。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { FileText } from "lucide-react";
import { ToolScaffold, splitToolPath } from "./tool-scaffold";
import type { ToolDef } from "./tool-definitions";

const mockOpen = vi.fn();
const { dropHandlers } = vi.hoisted(() => ({
  dropHandlers: [] as Array<(event: unknown) => void>,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => mockOpen(...args),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("~/lib/host-env", () => ({ isElevated: async () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: (event: unknown) => void) => {
      dropHandlers.push(handler);
      return () => {};
    },
  }),
}));
// 捕获宿主交给渲染器的入参：契约是 { source, reportRoot }（文件身份归宿主）。
const { mockResolveRenderer } = vi.hoisted(() => ({ mockResolveRenderer: vi.fn() }));
vi.mock("~/renderers/index", () => ({
  resolveRenderer: mockResolveRenderer,
}));

const def: ToolDef = {
  id: "text",
  label: "文本/日志",
  description: "文本查看",
  icon: FileText,
  filterExtensions: ["txt", "log"],
  render: "text-view",
  module: "text",
};

function mount(initialEntry = "/tools/text") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToolScaffold def={def} />
    </MemoryRouter>,
  );
}

function drop(paths: string[]) {
  act(() => {
    for (const h of dropHandlers) {
      h({ payload: { type: "drop", paths, position: { x: 0, y: 0 } } });
    }
  });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  dropHandlers.length = 0;
  mockResolveRenderer.mockImplementation(() => <div data-testid="mock-renderer" />);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("splitToolPath（绝对路径 → 渲染器标识符）", () => {
  it("正斜杠路径", () => {
    expect(splitToolPath("/home/user/logs/system.log")).toEqual({
      reportRoot: "/home/user/logs",
      path: "system.log",
    });
  });

  it("Windows 反斜杠路径归一为正斜杠", () => {
    expect(splitToolPath("F:\\data\\evtx\\task.db")).toEqual({
      reportRoot: "F:/data/evtx",
      path: "task.db",
    });
  });
});

describe("工具区-通用脚手架", () => {
  it("shows empty prompt with select-file button", () => {
    mount();
    expect(screen.getByTestId("tool-file-btn-text")).toBeTruthy();
    expect(screen.getByTestId("tool-drop-hint-text")).toBeTruthy();
    expect(screen.getByText("请选择文件，或把文件拖到这里")).toBeTruthy();
  });

  it("mounts the renderer after a file is chosen via Tauri dialog", async () => {
    mockOpen.mockResolvedValue("/home/user/logs/system.log");

    mount();
    fireEvent.click(screen.getByTestId("tool-file-btn-text"));

    await waitFor(() => expect(screen.getByTestId("mock-renderer")).toBeTruthy());
    // 路径显示在工具栏（URL 是唯一的文件身份事实源）
    expect(screen.getByText("system.log")).toBeTruthy();
    // 渲染器只拿到标识符：basename 作 path、dirname 作 reportRoot
    expect(mockResolveRenderer).toHaveBeenCalledWith(
      expect.objectContaining({ path: "system.log", module: "text", label: "文本/日志", render: "text-view" }),
      "/home/user/logs",
    );
  });

  it("stays empty when the dialog is cancelled", async () => {
    mockOpen.mockResolvedValue(null);

    mount();
    fireEvent.click(screen.getByTestId("tool-file-btn-text"));
    await waitFor(() => {});

    expect(screen.getByTestId("tool-drop-hint-text")).toBeTruthy();
    expect(mockResolveRenderer).not.toHaveBeenCalled();
  });

  it("shows a clear error when Tauri dialog is unavailable", async () => {
    mockOpen.mockRejectedValue(new Error("no tauri"));

    mount();
    fireEvent.click(screen.getByTestId("tool-file-btn-text"));

    await waitFor(() =>
      expect(screen.getByText("需要 Tauri 环境才能选择文件（浏览器环境无文件路径）")).toBeTruthy(),
    );
  });

  // ── 深链 / 首页拖入直达：?path= 即文件身份 ──

  it("mounts the renderer straight from ?path= (深链，或首页拖入后跳转)", async () => {
    mount("/tools/text?path=%2Fhome%2Fuser%2Flogs%2Fsystem.log");

    await waitFor(() => expect(screen.getByTestId("mock-renderer")).toBeTruthy());
    expect(mockResolveRenderer).toHaveBeenCalledWith(
      expect.objectContaining({ path: "system.log" }),
      "/home/user/logs",
    );
  });

  // ── 原生拖拽换文件 ──

  it("replaces the open file when another one is dropped", async () => {
    mount("/tools/text?path=%2Fhome%2Fuser%2Flogs%2Fsystem.log");
    await waitFor(() => expect(dropHandlers.length).toBeGreaterThan(0));

    drop(["F:\\data\\notes.log"]);

    await waitFor(() =>
      expect(mockResolveRenderer).toHaveBeenLastCalledWith(
        expect.objectContaining({ path: "notes.log" }),
        "F:/data",
      ),
    );
  });

  it("rejects multi-file drops", async () => {
    mount();
    await waitFor(() => expect(dropHandlers.length).toBeGreaterThan(0));

    drop(["/tmp/a.log", "/tmp/b.log"]);

    await waitFor(() => expect(screen.getByText("一次只能拖入一个文件")).toBeTruthy());
    expect(mockResolveRenderer).not.toHaveBeenCalled();
  });
});
