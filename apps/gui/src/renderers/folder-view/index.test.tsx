import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { FolderViewRenderer } from "./index";
import type { ReportSource } from "~/lib/report";

function src(overrides: Partial<ReportSource>): ReportSource {
  return {
    path: "Sysdiag/db",
    module: "copy",
    label: "火绒数据库",
    render: "folder-view",
    group: "Sysdiag",
    files: [
      { path: "Sysdiag/db/applog.db", size: 123456 },
      { path: "Sysdiag/db/config.db", size: 2048 },
      { path: "Sysdiag/db/db/hips.db", size: 510 },
    ],
    badge: 0,
    duration: 0,
    summary: null,
    error: null,
    ...overrides,
  };
}

describe("FolderViewRenderer", () => {
  it("renders the folder path and file count", () => {
    render(<FolderViewRenderer source={src({})} reportRoot="/root" />);

    expect(screen.getByText("Sysdiag/db")).toBeTruthy();
    expect(screen.getByText("3 个文件")).toBeTruthy();
  });

  it("renders each member file's name and formatted size", () => {
    render(<FolderViewRenderer source={src({})} reportRoot="/root" />);

    expect(screen.getByText("applog.db")).toBeTruthy();
    expect(screen.getByText("config.db")).toBeTruthy();
    expect(screen.getByText("hips.db")).toBeTruthy();

    // 123456 B -> 120.6 KB
    expect(screen.getByText("120.6 KB")).toBeTruthy();
    // 2048 B -> 2.0 KB
    expect(screen.getByText("2.0 KB")).toBeTruthy();
    // 510 B -> 510 B
    expect(screen.getByText("510 B")).toBeTruthy();
  });

  it("shows member path final segment as filename for nested members", () => {
    render(<FolderViewRenderer source={src({})} reportRoot="/root" />);

    // "Sysdiag/db/db/hips.db" -> filename "hips.db", not full path
    expect(screen.getByText("hips.db")).toBeTruthy();
    expect(screen.queryByText("Sysdiag/db/db/hips.db")).toBeNull();
  });

  it("renders empty state when no files", () => {
    render(<FolderViewRenderer source={src({ files: [] })} reportRoot="/root" />);

    expect(screen.getByText(/此文件夹无已复制成员文件/)).toBeTruthy();
  });
});
