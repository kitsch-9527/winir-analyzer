// ── lib/path 纯函数单测 ──
// joinAbs 于 2026-09-20 从 renderers/index.tsx 收敛至此（原为 sqlite-view 绑定的私有函数）。

import { describe, it, expect } from "vitest";
import { dirname, fileName, joinAbs } from "./path";

describe("joinAbs", () => {
  it("把 manifest 相对路径拼到 reportRoot", () => {
    expect(joinAbs("/root/out", "Sysdiag/db/applog.db")).toBe("/root/out/Sysdiag/db/applog.db");
  });

  it("反斜杠归一为正斜杠（工具区选中的 Windows 路径）", () => {
    expect(joinAbs("F:\\data\\evtx\\work", "task.db")).toBe("F:/data/evtx/work/task.db");
  });

  it("reportRoot 末尾已有斜杠时不产生双斜杠", () => {
    expect(joinAbs("/root/out/", "a.db")).toBe("/root/out/a.db");
  });

  it("reportRoot 为空时不抛错（退化为根路径）", () => {
    expect(joinAbs("", "a.db")).toBe("/a.db");
  });
});

// ── 拖拽落盘引入的边界（2026-09-20）──
// 原生 drop 给的是绝对路径，宿主用 dirname/fileName 拆成 { reportRoot, path } 交给渲染器
// （routes/tools/tool-scaffold.tsx::splitToolPath）。这些行为此前无人锁，补测。

describe("fileName / dirname", () => {
  it("fileName 兼容正/反斜杠", () => {
    expect(fileName("F:\\data\\evtx\\task.db")).toBe("task.db");
    expect(fileName("/home/u/system.log")).toBe("system.log");
    expect(fileName("a.txt")).toBe("a.txt");
  });

  it("dirname 归一为正斜杠", () => {
    expect(dirname("F:\\data\\evtx\\task.db")).toBe("F:/data/evtx");
    expect(dirname("/home/u/system.log")).toBe("/home/u");
  });

  it("dirname 对根盘符返回 \"C:\"，但 joinAbs 拼回后仍正确", () => {
    expect(dirname("C:\\task.db")).toBe("C:");
    expect(joinAbs(dirname("C:\\task.db"), fileName("C:\\task.db"))).toBe("C:/task.db");
  });

  it("UNC 路径保留前导双斜杠", () => {
    expect(dirname("\\\\srv\\share\\a.txt")).toBe("//srv/share");
  });

  it("无目录段时返回空串（joinAbs 退化为根路径）", () => {
    expect(dirname("a.txt")).toBe("");
    expect(dirname("/a.txt")).toBe("");
  });
});
