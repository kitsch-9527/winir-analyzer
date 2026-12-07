import { describe, it, expect } from "vitest";
import { parseFileTree, parseTextTree } from "./parse";

// 真实采集端样本（Sysdiag_20260824_141105/Sysdiag/fileTree.log 前 15 行）
const REAL_SAMPLE = `Sysdiag
├── LICENSE.3rd
├── VERSION
├── bin
│   ├── ARPProt.ui
│   ├── Autoruns.exe
│   ├── BugReport.exe
│   └── HipsDaemon.exe
├── etc
│   ├── config.ini
└── root.txt`;

describe("parseTextTree（ASCII 文本树 parser）", () => {
  it("解析真实样本：根 + 目录/文件两级", () => {
    const tree = parseTextTree(REAL_SAMPLE);
    expect(tree).not.toBeNull();
    expect(tree!.metadata).toMatchObject({ type: "folder", path: "Sysdiag" });
    const names = tree!.children.map((c) => c.metadata.path);
    expect(names).toEqual(["LICENSE.3rd", "VERSION", "bin", "etc", "root.txt"]);
    const bin = tree!.children.find((c) => c.metadata.path === "bin")!;
    expect(bin.metadata.type).toBe("folder");
    expect(bin.children.map((c) => c.metadata.path)).toEqual([
      "ARPProt.ui",
      "Autoruns.exe",
      "BugReport.exe",
      "HipsDaemon.exe",
    ]);
    // 叶子 → file
    expect(bin.children[0].metadata.type).toBe("file");
    expect(tree!.children.find((c) => c.metadata.path === "LICENSE.3rd")!.metadata.type).toBe("file");
  });

  it("多级嵌套（顶层再降回深度 1）", () => {
    const text = `root
├── a
│   ├── a1
│   │   └── a1x
│   └── a2
├── b`;
    const tree = parseTextTree(text)!;
    expect(tree.children.map((c) => c.metadata.path)).toEqual(["a", "b"]);
    const a = tree.children[0];
    expect(a.metadata.type).toBe("folder");
    const a1 = a.children[0];
    expect(a1.metadata.type).toBe("folder");
    expect(a1.children[0].metadata.path).toBe("a1x");
    expect(a.children[1].metadata.path).toBe("a2");
    const b = tree.children[1];
    expect(b.metadata.type).toBe("file");
  });

  it("空文本 / 全空白 → null", () => {
    expect(parseTextTree("")).toBeNull();
    expect(parseTextTree("\n  \n")).toBeNull();
  });

  it("非树行（提示/头部）跳过，不破坏树", () => {
    const text = `C:\\backup
volume info line
├── f1.txt`;
    const tree = parseTextTree(text)!;
    expect(tree.metadata.path).toBe("C:\\backup");
    expect(tree.children.map((c) => c.metadata.path)).toEqual(["f1.txt"]);
  });
});

describe("parseFileTree（JSON 树优先 / 文本树兜底）", () => {
  const JSON_TREE = JSON.stringify({
    metadata: { type: "folder", path: "root" },
    children: [{ metadata: { type: "file", path: "a.txt" }, children: [] }],
  });

  it("isJson=true 且内容是 JSON 树 → 走 JSON 分支", () => {
    const tree = parseFileTree(JSON_TREE, true)!;
    expect(tree.metadata.path).toBe("root");
    expect(tree.children[0].metadata.path).toBe("a.txt");
  });

  it("isJson=true 但内容不是 JSON → 落文本树兜底", () => {
    const tree = parseFileTree(REAL_SAMPLE, true)!;
    expect(tree.metadata.path).toBe("Sysdiag");
    expect(tree.children).toHaveLength(5);
  });

  it("isJson=false → 不看 JSON，直接走文本树", () => {
    // 即使内容是合法 JSON，isJson=false 也按文本树解析
    const tree = parseFileTree(REAL_SAMPLE, false)!;
    expect(tree.metadata.path).toBe("Sysdiag");
  });

  it("形状守卫：合法 JSON 但不是树 → 绝不把标量/数组当树传下去", () => {
    // 旧实现在这里只判 `!parsed`，`42` 会被原样当成树交给下游（下游按 metadata 取值即崩）。
    // 新契约：返回值要么是合法树节点，要么是 null —— 绝不是标量/数组。
    for (const bad of ["42", "null", '"just a string"', "[1,2]", '{"a":1}']) {
      const tree = parseFileTree(bad, true);
      if (tree !== null) {
        expect(typeof tree).toBe("object");
        expect(Array.isArray(tree)).toBe(false);
        expect(typeof tree.metadata).toBe("object");
        expect(Array.isArray(tree.children)).toBe(true);
      }
    }
    // 具体落到哪：这些单行内容会被文本树兜底成「只有一个根节点」的树，
    // 根名就是原文——这是有意的降级（输入混排时仍可显示），不是 bug。
    expect(parseFileTree("42", true)!.metadata.path).toBe("42");
  });

  it("children 缺省时补空数组（不因缺字段报错）", () => {
    const tree = parseFileTree('{"metadata":{"type":"folder","path":"r"}}', true)!;
    expect(tree.children).toEqual([]);
  });

  it("两条路都不成 → null", () => {
    expect(parseFileTree("", true)).toBeNull();
    expect(parseFileTree("", false)).toBeNull();
    expect(parseFileTree("\n  \n", true)).toBeNull();
  });
});
