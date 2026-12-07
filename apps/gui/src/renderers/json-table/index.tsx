// ── JSON 表格渲染器（Operator 系统 + VirtualTable 基座）──
// 数据通过 operator_load_file 加载，operator_query 分页/排序/搜索。
// 装载四态与分页引擎来自 lib/table-adapter 的共享适配器（与 csv-table 同一实现）。
// C4 compliant: all Tauri IO via pipeline layer, renderer only consumes data.

import { useMemo } from "react";
import type { ReportSource } from "~/lib/report";
import { loadJsonOperator, createJsonOperatorPageLoader } from "~/pipelines/json";
import {
  VirtualTable,
  PAGE_SIZE_ALL_ROWS,
} from "~/components/VirtualTable";
import {
  headersToColumns,
  useOperatorTableSource,
} from "~/lib/table-adapter";
import { ErrorBanner, EmptyTip, LoadingState } from "~/components/ui/primitives";

// ── Types ──

export interface JsonTableRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// ── Component ──

export function JsonTableRenderer({ source, reportRoot }: JsonTableRendererProps) {
  // ── 取数（共享适配器：session/headers/total/loading/error + 分页引擎）──
  const { sessionId, headers, totalRecords, loading, error, pageLoader } =
    useOperatorTableSource(
      loadJsonOperator,
      createJsonOperatorPageLoader,
      reportRoot,
      source.path,
    );

  const columns = useMemo(() => headersToColumns(headers), [headers]);

  if (error) {
    return <ErrorBanner error={error} />;
  }

  if (loading) {
    return <LoadingState text="加载数据中..." />;
  }

  if (totalRecords === 0) {
    return <EmptyTip />;
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <VirtualTable
        columns={columns}
        loadPage={pageLoader}
        pageSize={PAGE_SIZE_ALL_ROWS}
        reloadDeps={[sessionId]}
      />
    </div>
  );
}

export default JsonTableRenderer;
