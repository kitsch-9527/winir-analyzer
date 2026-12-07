// Shared helpers for renderers（folder-view / copy-view 文件清单渲染共用）。
// memberRender（扩展名 → render 兜底）已移入 renderers/index.tsx 注册表派生，本文件不再维护手写表。

export { fileName } from "~/lib/path";

/** 字节数 → 人类可读大小（B/KB/MB/GB/TB）。 */
export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const formatted = (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0);
  return `${formatted} ${units[i]}`;
}
