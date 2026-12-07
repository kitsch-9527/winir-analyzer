import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { CopyViewRenderer } from "./index";
import { resolveCopyMember } from "../index";
import type { ReportSource } from "~/lib/report";

function src(overrides: Partial<ReportSource>): ReportSource {
  return {
    path: "Sysdiag/db",
    module: "copy",
    label: "火绒数据库",
    render: "copy-view",
    group: "Sysdiag",
    files: [
      { path: "Sysdiag/db/applog.db", size: 123456, render: "text-view" },
      { path: "Sysdiag/db/config.db", size: 2048, render: "text-view" },
      { path: "Sysdiag/db/db/hips.db", size: 510, render: "text-view" },
    ],
    badge: 0,
    duration: 0,
    summary: null,
    error: null,
    ...overrides,
  };
}

describe("CopyViewRenderer", () => {
  it("shows '文件复制证据源' marker, path, label and file count", () => {
    render(<CopyViewRenderer source={src({})} reportRoot="/root" />);

    expect(screen.getByText("火绒数据库")).toBeTruthy();
    expect(screen.getByText("Sysdiag/db")).toBeTruthy();
    expect(screen.getByText("📄 文件复制证据源")).toBeTruthy();
    expect(screen.getByText("3 个文件")).toBeTruthy();
  });

  it("renders each member file's name, render and formatted size", () => {
    render(<CopyViewRenderer source={src({})} reportRoot="/root" />);

    expect(screen.getByText("applog.db")).toBeTruthy();
    expect(screen.getByText("config.db")).toBeTruthy();
    expect(screen.getByText("hips.db")).toBeTruthy();
    // render 列
    expect(screen.getAllByText("text-view")).toHaveLength(3);
    // 120.6 KB / 2.0 KB / 510 B
    expect(screen.getByText("120.6 KB")).toBeTruthy();
    expect(screen.getByText("2.0 KB")).toBeTruthy();
    expect(screen.getByText("510 B")).toBeTruthy();
  });

  it("falls back member render from extension when absent (legacy report)", () => {
    const legacy = src({
      files: [
        { path: "Sysdiag/db/cfg.json", size: 1 },
        { path: "Sysdiag/db/x.unknownext", size: 2, render: null },
      ],
    });
    render(<CopyViewRenderer source={legacy} reportRoot="/root" />);

    // 缺 render 时按扩展名兜底：.json→json-table；未知→text-view
    expect(screen.getByText("json-table")).toBeTruthy();
    expect(screen.getByText("text-view")).toBeTruthy();
  });

  it("list stays static — member 打开由左侧文件树深链驱动（清单不再行内切换）", () => {
    render(<CopyViewRenderer source={src({})} reportRoot="/root" />);

    fireEvent.click(screen.getByText("applog.db"));
    // 不再有行内「返回文件列表」切换
    expect(screen.queryByText("返回文件列表")).toBeNull();
    expect(screen.getByText("3 个文件")).toBeTruthy();
  });

  it("resolveCopyMember 深链解析成员为对应叶子渲染器", () => {
    expect(resolveCopyMember(src({}), "/root", "Sysdiag/db/config.db")).not.toBeNull();
    // 缺 render 且扩展名未知 → memberRender 兜底 text-view，仍可解析
    const legacy = src({
      files: [{ path: "Sysdiag/db/x.unknownext", size: 1, render: null }],
    });
    expect(resolveCopyMember(legacy, "/root", "Sysdiag/db/x.unknownext")).not.toBeNull();
  });

  it("resolveCopyMember 对未知成员路径返回 null", () => {
    expect(resolveCopyMember(src({}), "/root", "Sysdiag/db/nonexistent.db")).toBeNull();
  });

  it("renders empty state when no files", () => {
    render(<CopyViewRenderer source={src({ files: [] })} reportRoot="/root" />);
    expect(screen.getByText(/此文件夹无已复制成员文件/)).toBeTruthy();
  });
});
