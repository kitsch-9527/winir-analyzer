// ── 文件树载荷 parser（纯函数，Domain 层，零 IO）──
// 两种输入源，同一输出形状：
//   1) 文本树（采集端 fileTree.log 的 ASCII 树，如 "Sysdiag ├── bin │ ├── HipsDaemon.exe"）
//      —— tree / tree /f 类命令输出的 ├── └── │ 缩进格式
//   2) JSON 树（backup-tree.json / 工具区 .json）
// 输出形状与 components/file-tree-view 的 BackupFileNode 结构一致——
// 文本树没有目录标记，约定「有子节点 → folder」。
//
// 纯函数 + 单测，任意渲染器可复用；不接受 IO。

export interface TextTreeEntry {
  metadata: {
    type: "folder" | "file";
    path: string;
    file_size?: string;
    time?: string;
  };
  children: TextTreeEntry[];
}

const TREE_LINE_RE = /^((?:[│├└] {3}| {4})*)(?:├── |└── )(.*)$/;

/** 解析文本树；空/无有效行返回 null。 */
export function parseTextTree(text: string): TextTreeEntry | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return null;

  const rootName = lines[0].replace(/[├└│]/g, "").trim() || "root";
  const root: TextTreeEntry = {
    metadata: { type: "folder", path: rootName },
    children: [],
  };
  const stack: { node: TextTreeEntry; depth: number }[] = [{ node: root, depth: 0 }];

  for (let i = 1; i < lines.length; i++) {
    const m = lines[i].match(TREE_LINE_RE);
    if (!m) continue; // 非树行（如安全提示）跳过
    const prefix = m[1] ?? "";
    const name = (m[2] ?? "").trim();
    if (!name) continue;

    // 深度 = 1 + 每 4 个缩进字符一级（│   / 空格 混排皆计 4）
    const depth = 1 + Math.floor(prefix.length / 4);
    const node: TextTreeEntry = {
      metadata: { type: "file", path: name },
      children: [],
    };
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ node, depth });
  }

  annotate(root);
  return root;
}

function annotate(node: TextTreeEntry): void {
  for (const child of node.children) annotate(child);
  if (node.children.length > 0) node.metadata.type = "folder";
}

/**
 * 文件树载荷解析（JSON 树优先，失败落文本树兜底）。
 *
 * `isJson` 只表示「期望是 JSON 树」——采集场景输入可能混排，所以 JSON 解析失败
 * 不直接报错，而是继续尝试文本树。两条路都不成返回 null，由调用方决定错误文案。
 *
 * 形状守卫：`JSON.parse` 对 `"42"` / `"null"` / `"[1,2]"` 都会成功，但这些不是树。
 * 旧实现在这里只判 `!parsed`，非对象值会被当成树往下传（下游按 `metadata` 取值即崩）。
 */
export function parseFileTree(text: string, isJson: boolean): TextTreeEntry | null {
  if (isJson) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isTreeNode(parsed)) return parsed;
    } catch {
      // JSON 树解析失败：落到文本树兜底（输入罕见混排时仍可显示）
    }
  }
  return parseTextTree(text);
}

/** 形状守卫：非 null 对象 + `metadata` 是对象（`children` 缺省按空数组补）。 */
function isTreeNode(value: unknown): value is TextTreeEntry {
  if (typeof value !== "object" || value === null) return false;
  const meta = (value as { metadata?: unknown }).metadata;
  if (typeof meta !== "object" || meta === null) return false;
  const node = value as { children?: unknown };
  if (node.children === undefined) node.children = [];
  return Array.isArray(node.children);
}
