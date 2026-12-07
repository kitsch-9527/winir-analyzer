// ── Types (auto-generated from Rust structs via ts-rs) ──

export type { Report } from "~/lib/generated/report";
export type { ReportSummary } from "~/lib/generated/ReportSummary";
export type { ReportSource } from "~/lib/generated/ReportSource";
export type { FileMeta } from "~/lib/generated/FileMeta";
// process-view（G2/G3）：进程清单行 + 主从联动单元
export type { ProcessRow } from "~/lib/generated/ProcessRow";
export type { ProcessEvidence } from "~/lib/generated/ProcessEvidence";

// ── 类型转出口（本文件只此一职）──
//
// 本文件曾同时是 `peek_report` / `get_report` / `read_source_file` 的 invoke 包装所在地。
// 2026-09-18 删除那三个函数，理由有二：
//   1. 全仓零调用（只有本文件自引用）——见 `docs/architecture-review-2026-09-18.md`；
//   2. 它们的返回值标注 `Promise<Report>` 实际解析到的是 **DOM Reporting API 的 `Report`**
//      （`lib.dom.d.ts`），而不是本仓 ts-rs 生成的 `Report`：上面只有 `export type … from`
//      再导出，并未在本地绑定。类型检查因此一直是绿的，错误被静默掩盖。
//
// 取数一律走 `~/pipelines/`（C4，见 `docs/constraints.md`）；本文件只保留类型转出口，
// 全仓有 17 处 `import type { … } from "~/lib/report"` 依赖它。
