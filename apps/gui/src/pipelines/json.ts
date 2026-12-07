// ── JSON Pipeline (Operator system) ──
// 装载与查询引擎已收口到 pipelines/operator-source.ts 共享适配器（与 csv 同一实现）；
// 本模块只保留 json 的既有导出名（渲染器 / 测试的接缝）。
// C4 compliant: all Tauri IO lives in pipeline layer.

import { loadOperatorSource, type OperatorSourceHandle } from "./operator-source";

// 既有消费方从本模块导入这两个名字，接缝保持不变。
export { createOperatorPageLoader as createJsonOperatorPageLoader } from "./operator-source";
export type { OperatorPageLoaderOptions } from "./operator-source";

/**
 * Load a JSON file via the operator system.
 * Returns session_id for subsequent queries (idempotent: same file → same session).
 * 列类型透传算子推断结果（json 展平后可能含 Number / Integer）。
 */
export function loadJsonOperator(
  reportRoot: string,
  path: string,
): Promise<OperatorSourceHandle> {
  return loadOperatorSource(reportRoot, path);
}
