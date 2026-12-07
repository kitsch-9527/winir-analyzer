// ── Process Pipeline (process-view 取数) ──
// All Tauri IO lives here. Renderer only consumes data. (C4：渲染器不得直接 invoke)
//
// 与 copy-view 的分野：copy-view 是**纯展示、零 IO**（素材全在 report.json 的 files[] 里）；
// process-view 需要详情 JSON 的**内容**（report.json 只声明成员路径，不含内容），
// 故必须经本层读盘——这也是 process-view 是「视图」而非「清单」的原因。

import { invoke } from "@tauri-apps/api/core";
import type { ProcessEvidence } from "~/lib/report";

/** 详情成员的路径约定（与 CLI 仓 `docs/process-evidence-design.md` §1 一致）：
 *  `.../proc_detail/<pid>.json`。Rust 侧同样只认这个形态，两处判据必须同源。 */
export function isDetailMember(relPath: string): boolean {
  const parts = relPath.split(/[/\\]/);
  const name = parts[parts.length - 1] ?? "";
  return (parts[parts.length - 2] ?? "") === "proc_detail" && /^\d+\.json$/.test(name);
}

/** 从详情成员路径解出 pid（与 Rust `detail_pid` 同判据）。 */
export function detailPid(relPath: string): number | null {
  if (!isDetailMember(relPath)) return null;
  const parts = relPath.split(/[/\\]/);
  const name = parts[parts.length - 1] ?? "";
  const pid = Number(name.slice(0, -".json".length));
  return Number.isSafeInteger(pid) && pid >= 0 ? pid : null;
}

/** 读进程清单 + 逐份详情，组装主从联动单元（`load_process_evidence` 命令）。 */
export async function loadProcessEvidence(
  reportRoot: string,
  processesPath: string | null,
  detailPaths: string[],
): Promise<ProcessEvidence> {
  return invoke<ProcessEvidence>("load_process_evidence", {
    reportRoot,
    processesPath,
    detailPaths,
  });
}
