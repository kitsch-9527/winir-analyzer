// ── Report Pipeline ──
// manifest（report.json）取数入口（C4：invoke 只在 pipelines/；C8：DataPage 取 report 本身也经此）。

import { invoke } from "@tauri-apps/api/core";
import type { Report } from "~/lib/report";

/** 取报告根目录的 manifest（`get_manifest` 命令）。
 *  注意必须用本地 `import type` 绑定 ts-rs 生成的 `Report`——裸写 `Report` 标识符会
 *  解析到 DOM Reporting API 的同名全局类型（见 `lib/report.ts` 注记）。 */
export async function loadManifest(reportRoot: string): Promise<Report> {
  return invoke<Report>("get_manifest", { path: reportRoot });
}
