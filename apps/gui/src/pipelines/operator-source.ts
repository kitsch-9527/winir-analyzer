// ── Operator Source Adapter（算子会话共享取数适配器）──
// 算子支撑的表格渲染器（csv / json / …）的**唯一**算子 IO 接缝：会话装载 + 分页查询引擎。
// All Tauri IO lives here（C4）：渲染器只消费本层返回的数据形状。
// 排序 / 搜索 / 分页一律在算子侧完成，本层只做「线上形状 → 前端形状」转换。
// 本文件收口了原先 pipelines/csv.ts 与 pipelines/json.ts 的逐字重复实现。

import { invoke } from "@tauri-apps/api/core";
import type { ColumnDef } from "~/lib/generated/ColumnDef";
import type { OperatorSourceHandle } from "~/lib/table-adapter";
import type { PageLoader } from "~/components/VirtualTable";

// 会话句柄契约定义在 lib/table-adapter（glue 层），此处再导出，消费方无需多跳。
export type { OperatorSourceHandle };

// ── Wire shapes（operator_* 命令的返回结构）──

export interface OperatorLoadResult {
  db_path: string;
  total_records: number;
  render: string;
  session_id: string;
  normalized_db_path?: string | null;
}

export interface OperatorColumnDef {
  name: string;
  col_type: string;
  label?: string | null;
}

export interface OperatorQueryResult {
  columns: OperatorColumnDef[];
  rows: unknown[][];
  total: number;
  offset: number;
  limit: number;
}

// ── 装载 ──

export interface LoadOperatorSourceOptions {
  /** 显式指定算子模块（如 evtx-analysis）；缺省由后端按扩展名判定。 */
  module?: string;
  /** 列类型归一；缺省透传算子推断的 col_type。 */
  colType?: (column: OperatorColumnDef) => ColumnDef["col_type"];
}

function defaultColType(column: OperatorColumnDef): ColumnDef["col_type"] {
  return column.col_type as ColumnDef["col_type"];
}

/**
 * 装载文件并探测列定义。会话幂等：同 (reportRoot, path) → 同 session_id。
 * 表头探测走 limit=0 查询——只取列定义、不取行（插件双模式契约录制逐字依赖此序列）。
 */
export async function loadOperatorSource(
  reportRoot: string,
  path: string,
  options: LoadOperatorSourceOptions = {},
): Promise<OperatorSourceHandle> {
  const { module, colType = defaultColType } = options;

  const result = await invoke<OperatorLoadResult>("operator_load_file", {
    path,
    reportRoot,
    ...(module ? { module } : {}),
  });

  const probe = await invoke<OperatorQueryResult>("operator_query", {
    sessionId: result.session_id,
    params: { offset: 0, limit: 0, sort: null, filter: null, search: null },
  });

  return {
    sessionId: result.session_id,
    totalRecords: result.total_records,
    headers: probe.columns.map((c) => ({ name: c.name, col_type: colType(c) })),
  };
}

// ── 查询引擎 ──

export interface OperatorPageLoaderOptions {
  sessionId: string;
  headers: ColumnDef[];
}

/**
 * 构造算子支撑的 PageLoader。排序只取首列（VirtualTable 当前为单列排序），
 * 全局搜索透传算子；列过滤尚未接入算子，恒为 null。
 */
export function createOperatorPageLoader({
  sessionId,
  headers,
}: OperatorPageLoaderOptions): PageLoader {
  return async (offset, limit, sorts, _filters, globalSearch) => {
    const sort =
      sorts.length > 0
        ? { field: sorts[0].column, order: sorts[0].direction }
        : null;

    const result = await invoke<OperatorQueryResult>("operator_query", {
      sessionId,
      params: {
        offset,
        limit,
        sort,
        filter: null,
        search: globalSearch || null,
      },
    });

    return { rows: rowsToRecords(result.rows, headers), total: result.total };
  };
}

/** 位置化行 → 以列名为键的记录；null / undefined → 空串。 */
export function rowsToRecords(
  rows: unknown[][],
  headers: ColumnDef[],
): Record<string, string>[] {
  return rows.map((row) => {
    const record: Record<string, string> = {};
    headers.forEach((h, i) => {
      const value = row[i];
      record[h.name] = value === null || value === undefined ? "" : String(value);
    });
    return record;
  });
}
