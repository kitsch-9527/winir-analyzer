// ── VirtualTable 版 FileTree 文件列表测试 ──

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { FileListTable } from "../file-tree-view";

beforeEach(() => {
  cleanup();
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FileListTable (VirtualTable file list)", () => {
  it("shows prompt when no folder selected", () => {
    render(<FileListTable fileRows={[]} selectedFolderPath={null} />);
    expect(screen.getByText("请选择一个文件夹")).toBeTruthy();
  });

  it("shows empty state when folder has no files", () => {
    render(<FileListTable fileRows={[]} selectedFolderPath="/some/folder" />);
    expect(screen.getByText("该文件夹无文件")).toBeTruthy();
  });

  it("renders file rows with VirtualTable", async () => {
    const files = [
      { filename: "report.pdf", file_size: "1.2 MB", time: "2026-01-15" },
      { filename: "notes.txt", file_size: "200 KB", time: "2026-01-20" },
    ];
    render(<FileListTable fileRows={files} selectedFolderPath="/backup/docs" />);

    // VirtualTable renders toolbar + headers
    await waitFor(() => {
      expect(screen.getByPlaceholderText("搜索所有列...")).toBeTruthy();
    });

    // Column headers
    expect(screen.getByText(/^文件名$/)).toBeTruthy();
    expect(screen.getByText(/^大小$/)).toBeTruthy();
    expect(screen.getByText(/^时间$/)).toBeTruthy();

    // Data rows
    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(screen.getByText("1.2 MB")).toBeTruthy();
    expect(screen.getByText("notes.txt")).toBeTruthy();
  });
});
