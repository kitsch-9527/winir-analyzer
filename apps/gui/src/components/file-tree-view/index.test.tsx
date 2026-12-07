import { describe, it, expect } from "vitest";
import { resolveRelativePath, type BackupFileNode } from "./index";

function node(path: string, children: BackupFileNode[] = []): BackupFileNode {
  return { metadata: { type: children.length > 0 ? "folder" : "file", path }, children };
}

const root = node("Sysdiag", [
  node("LICENSE.3rd"),
  node("bin", [
    node("HipsDaemon.exe"),
    node("hrCtxMenu", [node("Assets", [node("a.bmp")])]),
  ]),
]);
const bin = root.children[1];
const hrCtxMenu = bin.children[1];
const assets = hrCtxMenu.children[0];

describe("resolveRelativePath（文件树根相对路径，防右栏头部根目录重复）", () => {
  it("root 自身 → 空串（头部只显示根目录，不出现 根\\根）", () => {
    expect(resolveRelativePath(root, root)).toBe("");
  });

  it("一级文件夹 → 单段相对路径", () => {
    expect(resolveRelativePath(root, bin)).toBe("bin");
  });

  it("深层文件夹 → 多段相对路径（与 folderMap/treeData id 同坐标系）", () => {
    expect(resolveRelativePath(root, hrCtxMenu)).toBe("bin/hrCtxMenu");
    expect(resolveRelativePath(root, assets)).toBe("bin/hrCtxMenu/Assets");
  });

  it("不在树中的节点 → null", () => {
    expect(resolveRelativePath(root, node("ghost"))).toBeNull();
  });
});
