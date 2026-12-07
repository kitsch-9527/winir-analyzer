// ── CSV Pipeline (Operator system) ──
// csv 专属口径只剩「列类型一律按文本」一条；装载与查询引擎已收口到
// pipelines/operator-source.ts 共享适配器（与 json 同一实现）。
// C4 compliant: all Tauri IO lives in pipeline layer.

import { loadOperatorSource, type OperatorSourceHandle } from "./operator-source";

// 既有消费方（渲染器 / 插件双模式契约测试）从本模块导入这两个名字，接缝保持不变。
export { createOperatorPageLoader } from "./operator-source";
export type { OperatorPageLoaderOptions } from "./operator-source";

/**
 * Load a CSV file via the operator system.
 * Returns session_id for subsequent queries (idempotent: same file → same session).
 * CSV 单元格全部按文本处理，算子推断的列类型不参与展示。
 */
export function loadCsvOperator(
  reportRoot: string,
  path: string,
): Promise<OperatorSourceHandle> {
  return loadOperatorSource(reportRoot, path, { colType: () => "String" });
}
