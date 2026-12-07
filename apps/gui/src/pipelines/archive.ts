// ── Archive Pipeline ──
// 归档/目录装载（`load_archive`）的取数入口。文件还是目录由后端 is_dir/is_file 判定，前端不猜。

import { invoke } from "@tauri-apps/api/core";

/** 装载一个 .zip 归档（或目录），返回解压根路径。 */
export async function loadArchive(path: string): Promise<string> {
  return invoke<string>("load_archive", { path });
}
