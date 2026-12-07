import { describe, it, expect } from "vitest";
import { buildTreeItems, type TreeNode } from "~/lib/tree-items";
import type { ReportSource } from "~/lib/report";

function src(overrides: Partial<ReportSource>): ReportSource {
  return {
    path: "default/path",
    module: "test",
    label: "Test",
    render: "text",
    badge: 0,
    duration: 0,
    summary: null,
    error: null,
    group: null,
    ...overrides,
  };
}

describe("buildTreeItems — explicit group", () => {
  it("source with explicit top-level group becomes child of a branch", () => {
    const sources: ReportSource[] = [
      src({ module: "system-info", label: "系统信息", path: "system/sysinfo.log", group: "system" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toEqual<TreeNode[]>([
      {
        label: "system",
        group: "system",
        type: "branch",
        badge: 0,
        children: [
          { module: "system-info", label: "系统信息", type: "leaf", path: "system/sysinfo.log", badge: 0 },
        ],
      },
    ]);
  });

  it("multiple sources in same group merge under one branch", () => {
    const sources: ReportSource[] = [
      src({ label: "A", path: "system/a", group: "system", badge: 1 }),
      src({ label: "B", path: "system/b", group: "system", badge: 2 }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toHaveLength(1);
    const branch = result[0];
    expect(branch).toMatchObject({ type: "branch", group: "system", label: "system", badge: 3 });
    expect(branch.children).toHaveLength(2);
  });

  it("multi-level group path builds nested branches", () => {
    const sources: ReportSource[] = [
      src({ label: "HipsDaemon.exe 进程", path: "Sysdiag/proc/HipsDaemon.exe/data.json", group: "Sysdiag/proc" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toEqual<TreeNode[]>([
      {
        label: "Sysdiag",
        group: "Sysdiag",
        type: "branch",
        badge: 0,
        children: [
          {
            label: "proc",
            group: "Sysdiag/proc",
            type: "branch",
            badge: 0,
            children: [
              { module: "test", label: "HipsDaemon.exe 进程", type: "leaf", path: "Sysdiag/proc/HipsDaemon.exe/data.json", badge: 0 },
            ],
          },
        ],
      },
    ]);
  });

  it("mixed groups produce separate top-level branches in first-occurrence order", () => {
    const sources: ReportSource[] = [
      src({ label: "系统信息", path: "system/sysinfo.log", group: "system" }),
      src({ label: "事件日志(System)", path: "EventLogs/System.evtx", group: "EventLogs" }),
      src({ label: "VERSION", path: "Sysdiag/VERSION", group: "Sysdiag" }),
    ];

    const result = buildTreeItems(sources);

    expect(result.map((n) => n.group)).toEqual(["system", "EventLogs", "Sysdiag"]);
  });
});

describe("buildTreeItems — group fallback from path", () => {
  it("no group field: derives group from path dirname", () => {
    const sources: ReportSource[] = [
      src({ label: "系统信息", path: "system/sysinfo.log" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toEqual<TreeNode[]>([
      {
        label: "system",
        group: "system",
        type: "branch",
        badge: 0,
        children: [
          { module: "test", label: "系统信息", type: "leaf", path: "system/sysinfo.log", badge: 0 },
        ],
      },
    ]);
  });

  it("no group and multi-level path derives nested branches from full dirname", () => {
    const sources: ReportSource[] = [
      src({ label: "详情", path: "Sysdiag/proc/HipsDaemon.exe/data.json" }),
    ];

    const result = buildTreeItems(sources);

    // 兑底：group = 完整目录（Sysdiag/proc/HipsDaemon.exe），不折叠 per-exe 层
    expect(result).toEqual<TreeNode[]>([
      {
        label: "Sysdiag",
        group: "Sysdiag",
        type: "branch",
        badge: 0,
        children: [
          {
            label: "proc",
            group: "Sysdiag/proc",
            type: "branch",
            badge: 0,
            children: [
              {
                label: "HipsDaemon.exe",
                group: "Sysdiag/proc/HipsDaemon.exe",
                type: "branch",
                badge: 0,
                children: [
                  { module: "test", label: "详情", type: "leaf", path: "Sysdiag/proc/HipsDaemon.exe/data.json", badge: 0 },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("path with backslashes is normalized", () => {
    const sources: ReportSource[] = [
      src({ label: "A", path: "system\\sub\\file.log" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ type: "branch", group: "system", label: "system" });
    expect(result[0].children![0]).toMatchObject({
      type: "branch",
      group: "system/sub",
      label: "sub",
    });
  });
});

describe("buildTreeItems — top-level leaves", () => {
  it("source with no group and no path directory stays a top-level leaf", () => {
    const sources: ReportSource[] = [
      src({ module: "services", label: "服务列表", path: "services.csv", group: "" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toEqual<TreeNode[]>([
      { module: "services", label: "服务列表", type: "leaf", path: "services.csv", badge: 0 },
    ]);
  });

  it("source without label is skipped", () => {
    const sources: ReportSource[] = [
      src({ label: "Visible", module: "m", path: "p", badge: 1 }),
      src({ label: "", module: "m", path: "q", badge: 2 }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toEqual<TreeNode[]>([
      { module: "m", label: "Visible", type: "leaf", path: "p", badge: 1 },
    ]);
  });
});

describe("buildTreeItems — badge aggregation", () => {
  it("branch badge sums children recursively", () => {
    const sources: ReportSource[] = [
      src({ label: "A", path: "a/x", group: "g", badge: 2 }),
      src({ label: "B", path: "b/y", group: "g/sub", badge: 3 }),
    ];

    const result = buildTreeItems(sources);

    // top: g (A under g, B under g/sub)
    expect(result).toHaveLength(1);
    expect(result[0].group).toBe("g");
    expect(result[0].badge).toBe(5);
    const sub = result[0].children!.find((c) => c.group === "g/sub")!;
    expect(sub.badge).toBe(3);
    expect(result[0].children!.find((c) => c.type === "leaf")!.badge).toBe(2);
  });
});

describe("buildTreeItems — copy source folder", () => {
  function copySrc(overrides: Partial<ReportSource>): ReportSource {
    return src({
      module: "copy",
      label: "火绒数据库",
      path: "Sysdiag/db",
      group: "",
      render: "copy-view",
      files: [
        { path: "Sysdiag/db/applog.db", size: 123, render: "text-view" },
        { path: "Sysdiag/db/config.db", size: 2048, render: "text-view" },
      ],
      ...overrides,
    });
  }

  it("turns a copy source into a folder branch with a list entry + direct members", () => {
    const result = buildTreeItems([copySrc({})]);

    expect(result).toHaveLength(1);
    const folder = result[0];
    expect(folder).toMatchObject({
      type: "branch",
      label: "火绒数据库",
      group: "copy:Sysdiag/db",
    });
    // 首子节点 = 全部文件入口（普通源叶子，id=path，badge=src.badge）
    expect(folder.children![0]).toMatchObject({
      type: "leaf",
      label: "全部文件 (2)",
      module: "copy",
      path: "Sysdiag/db",
      badge: 0,
      // 渲染层按此标记显示 label（全部文件 (N)）而非 path basename（db）
      folderEntry: true,
    });
    // 其余为成员叶子（memberFile 标记，path 指向父源）
    const members = folder.children!.slice(1);
    expect(members).toHaveLength(2);
    expect(members[0]).toMatchObject({
      type: "leaf",
      label: "applog.db",
      module: "copy",
      path: "Sysdiag/db",
      memberFile: "Sysdiag/db/applog.db",
      badge: 0,
    });
  });

  it("nests members under sub-directory branches relative to the source path", () => {
    const result = buildTreeItems([
      copySrc({
        files: [
          { path: "Sysdiag/db/applog.db", size: 1, render: "text-view" },
          { path: "Sysdiag/db/db/hips.db", size: 2, render: "text-view" },
        ],
      }),
    ]);

    const folder = result[0];
    const subdir = folder.children!.find((c) => c.type === "branch")!;
    expect(subdir).toMatchObject({
      type: "branch",
      label: "db",
      group: "copy:Sysdiag/db/db",
      children: [
        {
          type: "leaf",
          label: "hips.db",
          memberFile: "Sysdiag/db/db/hips.db",
        },
      ],
    });
    // 直接位于源目录的成员平铺在文件夹下
    expect(folder.children!.some((c) => c.memberFile === "Sysdiag/db/applog.db")).toBe(true);
  });

  it("expands members even when the copy source has no group (top-level folder)", () => {
    const result = buildTreeItems([
      copySrc({ path: "db.zip", group: "", files: [{ path: "db/a.log", size: 1, render: "text-view" }] }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].group).toBe("copy:db.zip");
    // 成员按相对源路径的子目录嵌套（与「nests members」用例同一规则）
    expect(result[0].children![1]).toMatchObject({
      type: "branch",
      label: "db",
      group: "copy:db.zip/db",
      children: [{ type: "leaf", memberFile: "db/a.log" }],
    });
  });

  it("group 路径含反斜杠时归一为 / 建分支（Sysdiag\\proc → Sysdiag > proc）", () => {
    const sources: ReportSource[] = [
      src({ label: "HipsDaemon.exe 进程", path: "Sysdiag/proc/HipsDaemon.exe/data.json", group: "Sysdiag\\proc" }),
    ];

    const result = buildTreeItems(sources);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ type: "branch", group: "Sysdiag", label: "Sysdiag" });
    expect(result[0].children![0]).toMatchObject({
      type: "branch",
      group: "Sysdiag/proc",
      label: "proc",
    });
  });

  it("does not expand non-copy sources (folder-view stays a plain leaf)", () => {
    const result = buildTreeItems([
      src({ module: "folder", label: "数据目录", path: "data/dir", render: "folder-view" }),
    ]);

    // folder-view 是普通叶子，无 copy: 文件夹
    expect(result[0].type).toBe("leaf");
    expect(result[0]).not.toHaveProperty("memberFile");
  });
});
