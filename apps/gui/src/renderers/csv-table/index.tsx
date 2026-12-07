// ── CSV 表格渲染器（Operator 系统 + VirtualTable 基座 + 三显示模式）──
// 数据通过 operator_load_file 加载，operator_query 分页/排序/搜索。
// 装载四态与分页引擎来自 lib/table-adapter 的共享适配器（与 json-table 同一实现）。
// C4 compliant: all Tauri IO via pipeline layer, renderer only consumes data.

import { useMemo, useState } from "react";
import { Table2, PanelBottom, Rows3 } from "lucide-react";
import type { ReportSource } from "~/lib/report";
import {
  loadCsvOperator,
  createOperatorPageLoader,
} from "~/pipelines/csv";
import {
  VirtualTable,
  PAGE_SIZE_ALL_ROWS,
} from "~/components/VirtualTable";
import {
  headersToColumns,
  useOperatorTableSource,
} from "~/lib/table-adapter";
import { ErrorBanner, EmptyTip, LoadingState } from "~/components/ui/primitives";
import { Button } from "~/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "~/components/ui/resizable";

// ── Types ──

export interface CsvTableRendererProps {
  source: ReportSource;
  reportRoot: string;
}

type CsvDisplayMode = "table" | "preview" | "fields";

const DISPLAY_MODES: { id: CsvDisplayMode; label: string; nextLabel: string; Icon: typeof Table2 }[] = [
  { id: "table", label: "仅表格", nextLabel: "列预览", Icon: Table2 },
  { id: "preview", label: "列预览", nextLabel: "字段表", Icon: PanelBottom },
  { id: "fields", label: "字段表", nextLabel: "仅表格", Icon: Rows3 },
];

// ── Component ──

export function CsvTableRenderer({ source, reportRoot }: CsvTableRendererProps) {
  // ── 取数（共享适配器：session/headers/total/loading/error + 分页引擎）──
  const { sessionId, headers, totalRecords, loading, error, pageLoader } =
    useOperatorTableSource(
      loadCsvOperator,
      createOperatorPageLoader,
      reportRoot,
      source.path,
    );

  // ── 视图状态 ──
  const [mode, setMode] = useState<CsvDisplayMode>("table");
  const [selectedRow, setSelectedRow] = useState<Record<string, string> | null>(null);
  const [selectedCol, setSelectedCol] = useState("");

  // ── Column definitions ──
  const columns = useMemo(
    () =>
      headersToColumns(headers, {
        defaultSize: 110,
        sizeOverrides: { message: 400, timestamp: 160 },
      }),
    [headers],
  );

  // ── State branches ──

  if (error) {
    return <ErrorBanner error={error} />;
  }

  if (loading) {
    return <LoadingState text="加载数据中..." />;
  }

  if (totalRecords === 0) {
    return <EmptyTip />;
  }

  // ── 三显示模式 ──

  const modeDef = DISPLAY_MODES.find((m) => m.id === mode) ?? DISPLAY_MODES[0];
  const effectiveCol =
    (selectedCol && headers.some((h) => h.name === selectedCol)
      ? selectedCol
      : headers[0]?.name) ?? "";

  const cycleMode = () => {
    const next = DISPLAY_MODES[(DISPLAY_MODES.findIndex((m) => m.id === mode) + 1) % DISPLAY_MODES.length];
    setMode(next.id);
  };

  const toolbarExtras = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 gap-1 px-2"
      aria-label={`切换显示模式，当前为${modeDef.label}`}
      title={`切换到${modeDef.nextLabel}`}
      onClick={cycleMode}
    >
      <modeDef.Icon className="h-4 w-4" />
      <span className="hidden sm:inline">模式：{modeDef.label}</span>
    </Button>
  );

  const tableSurface = (
    <div className="h-full min-h-0">
      <VirtualTable
        columns={columns}
        loadPage={pageLoader}
        pageSize={PAGE_SIZE_ALL_ROWS}
        reloadDeps={[sessionId]}
        toolbarExtras={toolbarExtras}
        onRowClick={(row) => setSelectedRow(row)}
      />
    </div>
  );

  if (mode === "table") {
    return <div className="flex flex-col h-full overflow-hidden">{tableSurface}</div>;
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <ResizablePanelGroup direction="vertical" className="flex-1 min-h-0">
        <ResizablePanel defaultSize="70%" minSize="20%">{tableSurface}</ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize="30%" minSize="10%">
          <div className="flex flex-col h-full min-h-0 border-t bg-background">
            <div className="shrink-0 px-2 py-1.5 border-b flex items-center gap-1.5 overflow-x-auto">
              <span className="text-xs text-muted-foreground shrink-0">
                {mode === "preview" ? "查看列" : "选中行详情"}
              </span>
              {mode === "preview" && (
                <select
                  className="flex-1 min-w-0 h-8 text-xs border rounded px-2 bg-background"
                  value={effectiveCol}
                  onChange={(e) => setSelectedCol(e.target.value)}
                >
                  {headers.map((h) => (
                    <option key={h.name} value={h.name}>{h.name}</option>
                  ))}
                </select>
              )}
            </div>
            <div className="flex-1 overflow-auto p-3">
              {selectedRow ? (
                mode === "preview" ? (
                  <div className="font-mono text-sm whitespace-pre-wrap break-words">
                    {selectedRow[effectiveCol] || "(空)"}
                  </div>
                ) : (
                  <table className="w-full text-xs border-collapse">
                    <tbody>
                      {headers.map((h) => (
                        <tr key={h.name} className="border-b border-border last:border-0">
                          <td className="py-1.5 pr-3 font-medium text-muted-foreground align-top whitespace-nowrap">
                            {h.name}
                          </td>
                          <td className="py-1.5 font-mono break-words">
                            {selectedRow[h.name] || "(空)"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : (
                <div className="text-sm text-muted-foreground">点击行以查看详情</div>
              )}
            </div>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

export default CsvTableRenderer;
