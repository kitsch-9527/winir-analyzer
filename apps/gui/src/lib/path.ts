// ── 路径小工具（fileName / dirname / joinAbs 收敛于此：渲染器、树构建 tree-items 共用）──

/** 路径末段（文件名），兼容正/反斜杠。 */
export function fileName(p: string): string {
  const norm = p.replace(/\\/g, "/");
  return norm.split("/").pop() ?? p;
}

/** 路径目录段；无目录（顶层）返回 ""。 */
export function dirname(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "" : norm.slice(0, idx);
}

/**
 * reportRoot（绝对目录）+ manifest 相对 path → 绝对路径，反斜杠归一为正斜杠。
 * 渲染器拿到的是标识符 `{ source, reportRoot }`；需要绝对路径的 IO（如 sqlite 的 `db_path`）
 * 一律经此拼接，不各自写一份。
 */
export function joinAbs(reportRoot: string, path: string): string {
  return `${reportRoot}/${path}`.replace(/\\/g, "/").replace(/\/+/g, "/");
}