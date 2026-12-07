// ── Shared Table Adapter（表格胶水共享适配器）──
// 算子支撑的表格渲染器（csv-table / json-table）共用的全部胶水：
//   headersToColumns        —— 算子列定义 → VirtualTable 列定义
//   useOperatorTableSource  —— 会话装载四态（session / headers / total / loading / error）+ 分页加载器
// 本模块**不含任何 Tauri IO**（IO 在 pipelines/operator-source.ts）。
// 排序 / 搜索 / 分页在算子侧完成，这里只映射形状。

import { useMemo } from "react";
import type { ColumnDef } from "~/lib/generated/ColumnDef";
import type { PageLoader } from "~/components/VirtualTable";
import { useAsyncData } from "~/hooks/use-async-data";

// ── 契约类型 ──

/** 装载成功的算子会话句柄（pipelines/operator-source.ts 的返回形状）。 */
export interface OperatorSourceHandle {
  sessionId: string;
  totalRecords: number;
  headers: ColumnDef[];
}

/** 算子会话装载器（pipelines/csv 的 loadCsvOperator 等）。 */
export type OperatorSourceLoader = (
  reportRoot: string,
  path: string,
) => Promise<OperatorSourceHandle>;

/** 分页加载器工厂（pipelines/operator-source 的 createOperatorPageLoader）。 */
export type OperatorPageLoaderFactory = (options: {
  sessionId: string;
  headers: ColumnDef[];
}) => PageLoader;

export interface OperatorTableSourceState {
  sessionId: string | null;
  headers: ColumnDef[];
  totalRecords: number;
  loading: boolean;
  error: string | null;
  /** 会话就绪后的分页加载器；未就绪时返回空页（VirtualTable 不会真正取数）。 */
  pageLoader: PageLoader;
}

/** 未装载时的空页加载器（稳定引用，避免下游 useMemo / reloadDeps 失效）。 */
const EMPTY_PAGE_LOADER: PageLoader = async () => ({ rows: [], total: 0 });

/** 未装载时的空列表（稳定引用，同上）。 */
const NO_HEADERS: ColumnDef[] = [];

// ── Hook ──

/**
 * 算子会话装载四态。取消语义复用 useAsyncData：deps 变化时丢弃在途结果，
 * 组件卸载后不再 setState。原先 csv / json 渲染器各持一份的 useEffect + 五个
 * useState 由此收敛为一处。
 */
export function useOperatorTableSource(
  load: OperatorSourceLoader,
  createPageLoader: OperatorPageLoaderFactory,
  reportRoot: string,
  path: string,
): OperatorTableSourceState {
  const { data, error, loading } = useAsyncData(
    () => load(reportRoot, path),
    [load, reportRoot, path],
    "加载数据失败",
  );

  const sessionId = data?.sessionId ?? null;
  const headers = data?.headers ?? NO_HEADERS;

  const pageLoader = useMemo(
    () => (sessionId ? createPageLoader({ sessionId, headers }) : EMPTY_PAGE_LOADER),
    [sessionId, headers, createPageLoader],
  );

  return {
    sessionId,
    headers,
    totalRecords: data?.totalRecords ?? 0,
    loading,
    error,
    pageLoader,
  };
}

// ── 列映射 ──

/** Convert operator column definitions to VirtualTable column definitions. */
export function headersToColumns(
  headers: ColumnDef[],
  options?: {
    defaultSize?: number;
    sizeOverrides?: Record<string, number>;
  },
) {
  const { defaultSize = 130, sizeOverrides } = options ?? {};
  return headers.map((h) => ({
    id: h.name,
    accessorKey: h.name,
    header: h.name,
    size: sizeOverrides?.[h.name] ?? defaultSize,
    minSize: 60,
    maxSize: 600,
    enableSorting: true,
  }));
}
