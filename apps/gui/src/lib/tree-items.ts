import type { ReportSource } from "~/lib/report";
import { fileName, dirname } from "./path";

export interface TreeNode {
  label: string;
  /** 叶子：源模块标识；分支（分组）：无。 */
  module?: string;
  type: "branch" | "leaf";
  /** 叶子：源文件相对路径；分支：无。 */
  path?: string;
  /** 分支：该分组节点的 group 路径（叶子无）。 */
  group?: string;
  children?: TreeNode[];
  badge: number;
  /** copy 成员叶子：成员相对报告根的路径（有值即为成员叶子；此时 path 指向父源）。 */
  memberFile?: string;
  /** copy 文件夹入口叶子（「全部文件 (N)」清单）：渲染层应显示 label 而非 path basename。 */
  folderEntry?: boolean;
}

/**
 * 该源的分组路径：显式 `group` 字段优先；否则从 `path` 的目录段兑底推导
 * （旧报告无 `group` 字段）；路径无目录时返回 ""（顶层叶子）。
 *
 * copy-view / folder-view 源代表"一个目录/档案"本身：缺省 group 时不按 path 推导，
 * 否则会把文件夹嵌到自己目录下的重复分支里（如 Sysdiag/db → Sysdiag/db/火绒数据库）。
 * 它们应作为顶层文件夹/叶子出现，除非 manifest 给了显式 group。
 */
function groupOf(src: ReportSource): string {
  if (src.group && src.group.trim() !== "") {
    return src.group;
  }
  if (src.render === "copy-view" || src.render === "folder-view") {
    return "";
  }
  const dir = src.path.replace(/\\/g, "/");
  const idx = dir.lastIndexOf("/");
  if (idx <= 0) return "";
  return dir.slice(0, idx);
}

function toLeaf(src: ReportSource): TreeNode {
  return {
    module: src.module,
    label: src.label,
    type: "leaf",
    path: src.path,
    badge: src.badge,
  };
}

/** 在 nodes 里按 group 路径找/建分支节点；不存在则创建并挂到该层末尾。 */
function ensureBranch(nodes: TreeNode[], seg: string, group: string): TreeNode {
  let branch = nodes.find((n) => n.type === "branch" && n.group === group);
  if (!branch) {
    branch = {
      label: seg,
      group,
      type: "branch",
      badge: 0,
      children: [],
    };
    nodes.push(branch);
  }
  return branch;
}

/** 自底向上累加分支 badge（叶子 badge 之和）。 */
function sumBadges(n: TreeNode): number {
  if (n.type === "leaf") return Math.max(0, n.badge);
  n.badge = n.children!.reduce((sum, c) => sum + sumBadges(c), 0);
  return n.badge;
}

/**
 * 把 copy 源构建为文件夹分支，成员严格藏在其下（命名空间 copy:<path>，与源 group 隔离）。
 * - 首子节点「📄 全部文件(N)」：打开清单（普通源叶子，id=src.path，无 file 时被高亮）。
 * - 成员按源相对路径嵌套：直接位于源目录的成员平铺在文件夹下；
 *   更深层目录用子分支（group = copy:<path>/<relDir>）。
 * 原地把文件夹分支 push 进 `host`。
 */
function withCopyFolder(src: ReportSource, host: TreeNode[]): void {
  const folderId = `copy:${src.path}`;
  const folder: TreeNode = {
    type: "branch",
    label: src.label,
    group: folderId,
    badge: 0,
    children: [
      {
        type: "leaf",
        label: `全部文件 (${src.files?.length ?? 0})`,
        module: src.module,
        path: src.path,
        badge: src.badge,
        folderEntry: true,
      },
    ],
  };
  host.push(folder);

  const strip = `${src.path.replace(/\\/g, "/")}/`;
  for (const f of src.files ?? []) {
    const memberPath = f.path;
    const rel = memberPath.startsWith(strip)
      ? memberPath.slice(strip.length)
      : memberPath;
    const relDir = dirname(rel);
    let level: TreeNode[] = folder.children!;
    let built = folderId;
    const segs = relDir ? relDir.split("/").filter(Boolean) : [];
    for (const seg of segs) {
      built = `${built}/${seg}`;
      level = ensureBranch(level, seg, built).children!;
    }
    level.push({
      type: "leaf",
      label: fileName(memberPath),
      module: src.module,
      path: src.path,
      memberFile: memberPath,
      badge: 0,
    });
  }
}

/**
 * 按每源的 group 路径构建多层树。
 * - 无 group（空）→ 顶层叶子
 * - group 为 "a/b" → a 分支下 b 分支下的叶子
 * - 分支节点显示 group 路径最后一段；顺序 = 首次出现顺序
 * - copy 源 → 文件夹分支（含「全部文件」入口 + 成员叶子），成员与源 group 命名空间隔离
 */
export function buildTreeItems(sources: ReportSource[]): TreeNode[] {
  const root: TreeNode[] = [];

  for (const src of sources) {
    if (!src.label) continue;
    // group 分隔符归一：数据端可能混用反斜杠（如 Sysdiag\\proc），统一按 / 建分支。
    const group = groupOf(src).replace(/\\/g, "/");
    let level = root;
    if (group) {
      const segs = group.split("/").filter(Boolean);
      let built = "";
      segs.forEach((seg) => {
        built = built ? `${built}/${seg}` : seg;
        level = ensureBranch(level, seg, built).children!;
      });
    }

    if (src.render === "copy-view") {
      withCopyFolder(src, level);
    } else {
      level.push(toLeaf(src));
    }
  }

  for (const n of root) sumBadges(n);
  return root;
}
