import { describe, it, expect } from "vitest";
import {
  RENDERER_DEFS,
  KNOWN_RENDERERS,
  rendererMap,
  memberRender,
  resolveRenderFor,
  resolveCopyMember,
  memberRendererOptions,
} from "./index";
import type { ReportSource } from "~/lib/report";

describe("渲染器注册表（唯一事实源）", () => {
  it("KNOWN_RENDERERS 派生自 RENDERER_DEFS（与数组等长）", () => {
    expect(KNOWN_RENDERERS).toHaveLength(RENDERER_DEFS.length);
    expect(KNOWN_RENDERERS).toEqual(RENDERER_DEFS.map((d) => d.render));
    expect(KNOWN_RENDERERS).toContain("sqlite-view");
    expect(KNOWN_RENDERERS).toContain("file-tree-view");
    for (const d of RENDERER_DEFS) {
      expect(rendererMap[d.render]).toBeTypeOf("function");
    }
  });

  it("render 值唯一（manifest 标识不允许重复）", () => {
    const renders = RENDERER_DEFS.map((d) => d.render);
    expect(new Set(renders).size).toBe(renders.length);
  });

  it("module 值唯一（工具卡路由段不允许重复）", () => {
    const modules = RENDERER_DEFS.map((d) => d.module);
    expect(new Set(modules).size).toBe(modules.length);
  });

  it("memberDirect 渲染器 extension 可达成员兜底（顺序即优先级）", () => {
    // 与旧手写表逐项等价（回归锁）
    expect(memberRender({ path: "a.csv" })).toBe("csv-table");
    expect(memberRender({ path: "a.json" })).toBe("json-table");
    expect(memberRender({ path: "a.txt" })).toBe("text-view");
    expect(memberRender({ path: "a.log" })).toBe("text-view"); // text-view 声明了 log
    expect(memberRender({ path: "a.md" })).toBe("text-view");
    expect(memberRender({ path: "a.reg" })).toBe("reg-view");
    expect(memberRender({ path: "a.evtx" })).toBe("evtx-view");
    // hrlog-view 已于 2026-09-18 功能下线：.hrlog 无渲染器认领 → 兜底 text-view
    expect(memberRender({ path: "a.hrlog" })).toBe("text-view");
    expect(memberRender({ path: "a.db" })).toBe("sqlite-view"); // 新派生：db → sqlite-view
    expect(memberRender({ path: "a.jpg" })).toBe("text-view"); // 未知扩展名
    expect(memberRender({ path: "noext" })).toBe("text-view");
  });

  it("显式 render 优先于扩展名兜底", () => {
    expect(memberRender({ render: "reg-view", path: "a.csv" })).toBe("reg-view");
  });

  it("resolveRenderFor：空 render 按扩展名兜底（真实报告 5 源分布）", () => {
    expect(resolveRenderFor({ render: "", path: "system/sysinfo.log" })).toBe("text-view");
    expect(resolveRenderFor({ render: "", path: "system/sysinfo.txt" })).toBe("text-view");
    expect(resolveRenderFor({ render: "", path: "system/procList.csv" })).toBe("csv-table");
    expect(resolveRenderFor({ render: "", path: "system/netports.csv" })).toBe("csv-table");
    expect(resolveRenderFor({ render: "sqlite-view", path: "Sysdiag/db/applog.db" })).toBe("sqlite-view");
  });
});

describe("copy 成员深链（sqlite-view 注册后 db 成员可解析）", () => {
  function src(): ReportSource {
    return {
      path: "Sysdiag/db",
      module: "copy",
      label: "火绒数据库",
      render: "copy-view",
      files: [
        { path: "Sysdiag/db/applog.db", size: 28672, render: "sqlite-view" },
        { path: "Sysdiag/db/config.db", size: 12288, render: "sqlite-view" },
        { path: "Sysdiag/db/scancc5.dat", size: 596400, render: "text-view" },
      ],
      badge: 0,
      duration: 0,
      summary: null,
      error: null,
    };
  }

  it("sqlite-view 成员（manifest render）深链可解析", () => {
    expect(resolveCopyMember(src(), "/root", "Sysdiag/db/applog.db")).not.toBeNull();
  });

  it("缺 render 的 db 成员按扩展名兜底 sqlite-view", () => {
    const legacy = src();
    legacy.files = [{ path: "Sysdiag/db/hips.db", size: 10, render: null }];
    expect(resolveCopyMember(legacy, "/root", "Sysdiag/db/hips.db")).not.toBeNull();
  });

  it("未知成员路径返回 null", () => {
    expect(resolveCopyMember(src(), "/root", "Sysdiag/db/nonexistent.db")).toBeNull();
  });

  it("overrideRender 人工覆盖声明渲染器（如 sqlite 成员的 VARDYHFS 降级）", () => {
    const s = src();
    // 默认按 manifest 声明 sqlite-view
    expect(resolveCopyMember(s, "/root", "Sysdiag/db/applog.db")).not.toBeNull();
    // 人工覆盖为 text-view 仍可解析（打开方式切换）
    expect(resolveCopyMember(s, "/root", "Sysdiag/db/applog.db", "text-view")).not.toBeNull();
    // 未知渲染器覆盖 → null（不静默降级）
    expect(resolveCopyMember(s, "/root", "Sysdiag/db/applog.db", "no-such-renderer")).toBeNull();
  });
});

describe("memberRendererOptions（成员「打开方式」清单）", () => {
  it("只含 memberDirect 渲染器，容器渲染器（copy/folder）排除", () => {
    const options = memberRendererOptions();
    const renders = options.map((o) => o.render);
    expect(renders).toContain("sqlite-view");
    expect(renders).toContain("text-view");
    expect(renders).not.toContain("copy-view");
    expect(renders).not.toContain("folder-view");
    expect(renders).toEqual(RENDERER_DEFS.filter((d) => d.memberDirect).map((d) => d.render));
  });
});
