// ── file-tree-view 渲染器测试 ──
// 关注点：取数三态（loading / error / data）走 `useAsyncData` 后的行为，
// 以及「JSON 树优先、文本树兜底、皆不成报错」的接线是否正确。
// 树的内部渲染由 `components/file-tree-view` 自己的测试覆盖，这里 mock 掉。

import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReportSource } from "~/lib/report";
import { FileTreeViewRenderer } from "./index";

// ── Mocks ──

const mockLoadTextOperator = vi.fn();
const mockLoadTextLines = vi.fn();

vi.mock("~/pipelines/text", () => ({
  loadTextOperator: (...args: unknown[]) => mockLoadTextOperator(...args),
  loadTextLines: (...args: unknown[]) => mockLoadTextLines(...args),
}));

vi.mock("~/components/file-tree-view", () => ({
  FileTreeView: ({ externalTreeData }: { externalTreeData: unknown }) => (
    <div data-testid="tree">{JSON.stringify(externalTreeData)}</div>
  ),
}));

// ── Fixtures ──

const REPORT_ROOT = "/tmp/report";

function source(path: string): ReportSource {
  return {
    path,
    module: "file-tree",
    label: "文件树",
    render: "file-tree-view",
    badge: 0,
    duration: 0.1,
    summary: null,
    error: null,
  };
}

/** 采集端 fileTree.log 风格：根 + 一级目录 + 二级文件。 */
const TEXT_TREE = ["Sysdiag", "├── bin", "│   └── HipsDaemon.exe", "└── config.ini"].join("\n");
const JSON_TREE = JSON.stringify({
  metadata: { type: "folder", path: "root" },
  children: [{ metadata: { type: "file", path: "a.txt" }, children: [] }],
});

/** 让 pipeline mock 返回成功的一页文本行。 */
function respondWith(text: string) {
  mockLoadTextOperator.mockResolvedValue({ sessionId: "s-1", totalRecords: 4 });
  mockLoadTextLines.mockResolvedValue({ lines: text.split("\n"), totalLines: 4, offset: 0 });
}

describe("FileTreeViewRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("初始渲染 loading 态", () => {
    mockLoadTextOperator.mockReturnValue(new Promise(() => {}));

    render(<FileTreeViewRenderer source={source("fileTree.log")} reportRoot={REPORT_ROOT} />);

    expect(screen.getByText("文件树加载中…")).toBeTruthy();
  });

  it("按 (reportRoot, path) 装载算子，并以 (sessionId, 0, 500) 拉首屏", async () => {
    respondWith(TEXT_TREE);

    render(<FileTreeViewRenderer source={source("fileTree.log")} reportRoot={REPORT_ROOT} />);

    await screen.findByTestId("tree");
    expect(mockLoadTextOperator).toHaveBeenCalledWith(REPORT_ROOT, "fileTree.log", undefined);
    expect(mockLoadTextLines).toHaveBeenCalledWith("s-1", 0, 500);
  });

  it("文本树：解析出根 + 两级子节点后交给 FileTreeView", async () => {
    respondWith(TEXT_TREE);

    render(<FileTreeViewRenderer source={source("fileTree.log")} reportRoot={REPORT_ROOT} />);

    const payload = JSON.parse((await screen.findByTestId("tree")).textContent ?? "null");
    expect(payload.metadata.path).toBe("Sysdiag");
    // bin 有子节点 → 按约定标为 folder
    expect(payload.children.map((c: { metadata: { path: string; type: string } }) => [c.metadata.path, c.metadata.type]))
      .toEqual([["bin", "folder"], ["config.ini", "file"]]);
  });

  it(".json 后缀走 JSON 树分支", async () => {
    respondWith(JSON_TREE);

    render(<FileTreeViewRenderer source={source("backup-tree.json")} reportRoot={REPORT_ROOT} />);

    const payload = JSON.parse((await screen.findByTestId("tree")).textContent ?? "null");
    expect(payload.metadata.path).toBe("root");
    expect(payload.children).toHaveLength(1);
  });

  it(".json 后缀但内容不是 JSON → 落文本树兜底（输入混排仍可显示）", async () => {
    respondWith(TEXT_TREE);

    render(<FileTreeViewRenderer source={source("mismatched.json")} reportRoot={REPORT_ROOT} />);

    const payload = JSON.parse((await screen.findByTestId("tree")).textContent ?? "null");
    expect(payload.metadata.path).toBe("Sysdiag");
  });

  it("两种解析都不成 → 报「无法解析文件树」", async () => {
    mockLoadTextOperator.mockResolvedValue({ sessionId: "s-1", totalRecords: 1 });
    mockLoadTextLines.mockResolvedValue({ lines: [""], totalLines: 1, offset: 0 });

    render(<FileTreeViewRenderer source={source("empty.log")} reportRoot={REPORT_ROOT} />);

    expect(await screen.findByText("无法解析文件树（既非 JSON 树也非文本树）")).toBeTruthy();
  });

  it("取数失败 → 显示错误消息", async () => {
    mockLoadTextOperator.mockRejectedValue(new Error("operator_load_file failed"));

    render(<FileTreeViewRenderer source={source("fileTree.log")} reportRoot={REPORT_ROOT} />);

    expect(await screen.findByText("operator_load_file failed")).toBeTruthy();
  });

  it("非 Error 抛出 → 用兜底文案", async () => {
    mockLoadTextOperator.mockRejectedValue("boom");

    render(<FileTreeViewRenderer source={source("fileTree.log")} reportRoot={REPORT_ROOT} />);

    expect(await screen.findByText("文件树加载失败")).toBeTruthy();
  });
});
