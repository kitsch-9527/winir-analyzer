// ── VirtualTable Component ──
// 数据入口（columns / loadPage / options）由 props 传入，hook 在组件内部调用。
//
// ⚠️ 调用方**不再持有** `VirtualTableApi`（2026-09-18 收窄）：原先那是个 17 成员的扁平句柄，
// 而 6 个调用方只是把它透传进来、一个成员都没用。唯一需要"看见"内部状态的场景
// （sqlite-view 的命中高亮）改走 `onGlobalFilterChange`。详见 docs/philosophy-review-2026-09-18.md §三 #4。

import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X, Columns } from "lucide-react";
import { Input } from "~/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "~/components/ui/dropdown-menu";
import {
  FilterPopover,
  TEXT_FILTER_MODES,
  NUMBER_FILTER_MODES,
} from "./filter";
import { CustomScrollbar } from "~/components/CustomScrollbar";
import { TruncatedWithTooltip } from "~/components/ui/truncated-with-tooltip";
import type { ColumnDef } from "@tanstack/react-table";
import { useVirtualTable } from "./useVirtualTable";
import type { PageLoader, VirtualTableInitialState } from "./useVirtualTable";

// ── Props ──

export interface VirtualTableProps {
  // ── 数据入口 ──
  // 2026-09-18 收窄：调用方不再持有 `VirtualTableApi`（那是个 17 成员的扁平袋子，
  // 而调用方实际一个成员都不需要——只是把它透传进来）。改为把数据入口当 props 传，
  // hook 由本组件内部调用；需要观察全局筛选的调用方用 `onGlobalFilterChange`。
  /** 列定义 */
  columns: ColumnDef<Record<string, string>>[];
  /** 分页装载器 */
  loadPage: PageLoader;
  /** 每页行数（默认 500；"显示全部"用 `PAGE_SIZE_ALL_ROWS`） */
  pageSize?: number;
  /** 行高（px，默认 28）。注意：不能直接叫 `rowHeight`——`api` 解构里已有同名成员 */
  rowHeight?: number;
  /** 声明式重载信号（元素身份变化 → 重查 page 0；内联数组安全） */
  reloadDeps?: unknown[];
  /** 初始排序 / 筛选 / 列宽 / 列筛选模式 */
  initialState?: VirtualTableInitialState;
  /** 全局筛选变化回调（仅在需要用它做高亮等场景时传入） */
  onGlobalFilterChange?: (value: string) => void;
  /** 工具栏右侧扩展按钮 */
  toolbarExtras?: ReactNode;
  /** 隐藏内置全局搜索框与「N 行 | M 列」计数（调用方有统一搜索入口时用，如 EVTX 工具栏） */
  hideToolbarSearch?: boolean;
  /** 最后一列弹性伸展填满容器宽度（消除右侧空白）；列宽拖拽仍生效（作为 minWidth） */
  stretchLastColumn?: boolean;
  /** 行点击回调 */
  onRowClick?: (row: Record<string, string>, index: number) => void;
  /** 选中行判定（按行身份）。传入后选中高亮完全由它驱动（排序/重载后高亮跟着数据走，
   *  不会停在旧行位置）；不传则回退到内置的点击索引态（仅视觉位置，排序后会指错行）。 */
  isRowSelected?: (row: Record<string, string>) => boolean;
  /** 超出渲染行数（上下各多少） */
  overscan?: number;
  /** 额外类名 */
  className?: string;
  /** 空状态提示 */
  emptyText?: string;
  /** 加载中提示 */
  loadingText?: string;
  /** 显示性能观测（首屏/最近操作 ms）。默认关；工具区大文件肉眼压测时开启 */
  showPerfStats?: boolean;
}

// ── Component ──

export function VirtualTable({
  columns,
  loadPage,
  pageSize,
  rowHeight: rowHeightOption,
  reloadDeps,
  initialState,
  onGlobalFilterChange,
  toolbarExtras,
  hideToolbarSearch = false,
  stretchLastColumn = false,
  onRowClick,
  isRowSelected,
  overscan = 60,
  className = "",
  emptyText = "无数据",
  loadingText = "加载中...",
  showPerfStats = false,
}: VirtualTableProps) {
  // hook 在本组件内部调用：调用方只提供数据入口，不接触内部句柄。
  const api = useVirtualTable(columns, loadPage, {
    pageSize,
    rowHeight: rowHeightOption,
    reloadDeps,
    initialState,
  });

  const {
    table,
    totalRows,
    getRow,
    loadingPages,
    rowHeight,
    scrollTop,
    setScrollTop,
    viewportHeight,
    setViewportHeight,
    columnTypes,
    fullUniqueValues,
    columnFilterModes,
    setColumnFilterMode,
    selectedRowIdx,
    setSelectedRowIdx,
    error,
    isInitialLoading,
    perf,
  } = api;

  // ── 全局筛选对外回调（唯一需要"看见"内部状态的场景）──
  // 逐值上报：只在筛选值真的变化时回调，避免调用方传内联函数导致每次渲染都触发。
  const globalFilterValue = (table.getState().globalFilter as string | undefined) ?? "";
  const reportedFilter = useRef<string | null>(null);
  useEffect(() => {
    if (reportedFilter.current === globalFilterValue) return;
    reportedFilter.current = globalFilterValue;
    onGlobalFilterChange?.(globalFilterValue);
  }, [globalFilterValue, onGlobalFilterChange]);

  const dataLoaded = totalRows > 0 || !isInitialLoading;
  const columns_ = table.getAllLeafColumns();
  const visibleCols = table.getVisibleLeafColumns();

  // ── 本地 ref（DOM 操作）──

  const headerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // ── 视口测量 ──

  const measureRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measure = () => setViewportHeight(el.clientHeight ?? 600);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [setViewportHeight]);

  // ── RAF 节流滚动 ──

  const rafRef = useRef<number | null>(null);
  const pendingScrollRef = useRef(0);
  const setScrollTopRaf = useCallback(
    (value: number) => {
      pendingScrollRef.current = value;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          setScrollTop(pendingScrollRef.current);
        });
      }
    },
    [setScrollTop],
  );

  // ── 滚动常量 ──

  const maxScrollTop = Math.max(0, totalRows * rowHeight - viewportHeight);

  // ── 滚轮处理 ──

  // 悬浮层选择器：HoverCard 内容 + 所有 radix popper 浮层(下拉/Popover)。
  // React Portal 事件沿组件树冒泡——浮层里的滚轮若不挡掉会同步滚动列表。
  const FLOATING_LAYER_SELECTOR =
    '[data-slot="hover-card-content"], [data-radix-popper-content-wrapper]';

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.(FLOATING_LAYER_SELECTOR)) return;
      e.preventDefault();
      const next = pendingScrollRef.current + e.deltaY;
      setScrollTopRaf(Math.max(0, Math.min(maxScrollTop, next)));
    },
    [maxScrollTop, setScrollTopRaf],
  );

  // ── 横向滚动同步 ──

  const handleBodyScroll = useCallback(() => {
    if (headerRef.current && scrollRef.current) {
      headerRef.current.scrollLeft = scrollRef.current.scrollLeft;
    }
  }, [headerRef, scrollRef]);

  // ── 可见行计算 ──

  const firstIdx = Math.max(0, Math.floor(scrollTop / rowHeight));
  const visCount = Math.ceil((viewportHeight + 1) / rowHeight);
  const rowStart = Math.max(0, firstIdx - overscan);
  const rowEnd = Math.min(totalRows, firstIdx + visCount + overscan + 1);
  const wrapperTop = rowStart * rowHeight - scrollTop;

  // ── 行点击 ──

  const handleRowClick = useCallback(
    (idx: number) => {
      setSelectedRowIdx(idx);
      const row = getRow(idx);
      if (row && onRowClick) onRowClick(row, idx);
    },
    [getRow, onRowClick, setSelectedRowIdx],
  );

  // ── 排序循环: none → asc → desc → none ──

  const toggleSort = useCallback(
    (colId: string) => {
      const current = table.getState().sorting;
      const existing = current.find((s) => s.id === colId);
      if (!existing) {
        table.setSorting([{ id: colId, desc: false }]);
      } else if (!existing.desc) {
        table.setSorting([{ id: colId, desc: true }]);
      } else {
        table.setSorting([]);
      }
    },
    [table],
  );

  // ── 筛选变化 ──

  const handleFilterChange = useCallback(
    (colId: string, newValue: string | string[]) => {
      table.setColumnFilters((prev) => {
        const rest = prev.filter((f) => f.id !== colId);
        if (newValue === "" || (Array.isArray(newValue) && newValue.length === 0)) {
          return rest;
        }
        return [...rest, { id: colId, value: newValue }];
      });
    },
    [table],
  );

  // ── 状态: 错误 ──

  if (error) {
    return (
      <div className={`flex items-center justify-center h-full text-destructive ${className}`}>
        {error}
      </div>
    );
  }

  // ── 状态: 无数据（初始加载完成且无结果）──

  if (dataLoaded && totalRows === 0) {
    return (
      <div className={`flex items-center justify-center h-full text-muted-foreground ${className}`}>
        {emptyText}
      </div>
    );
  }

  // ── 渲染 ──

  return (
    <div className={`flex flex-col h-full overflow-hidden ${className}`}>

      {/* ── Toolbar ── */}
      <div className="shrink-0 flex items-center gap-3 px-3 py-1.5 border-b bg-muted/20">
        {/* Global search + stats（统一搜索入口的调用方可隐藏） */}
        {!hideToolbarSearch && (
          <>
            <div className="relative w-56">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="搜索所有列..."
                className="h-7 pl-7 text-xs"
                value={table.getState().globalFilter}
                onChange={(e) => table.setGlobalFilter(e.target.value)}
                disabled={totalRows === 0 && !isInitialLoading}
              />
              {table.getState().globalFilter && (
                <button
                  className="absolute right-1 top-1/2 -translate-y-1/2 h-4 w-4 flex items-center justify-center rounded hover:bg-accent"
                  onClick={() => table.setGlobalFilter("")}
                >
                  <X className="h-2.5 w-2.5 text-muted-foreground" />
                </button>
              )}
            </div>

            {/* Stats */}
            {totalRows > 0 && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground shrink-0">
                <span className="tabular-nums">
                  {totalRows.toLocaleString()}
                  <span className="text-muted-foreground/60"> 行</span>
                </span>
                <span className="text-border/50">|</span>
                <span className="tabular-nums">{columns_.length} 列</span>
              </div>
            )}
          </>
        )}

        {/* Loading indicator */}
        {isInitialLoading && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <div className="animate-spin w-3 h-3 border-2 border-primary border-t-transparent rounded-full" />
            <span>{loadingText}</span>
          </div>
        )}

        {/* Loading pages indicator */}
        {!isInitialLoading && loadingPages.size > 0 && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <div className="animate-spin w-3 h-3 border-2 border-primary border-t-transparent rounded-full" />
            <span>加载分页...</span>
          </div>
        )}

        {/* Perf stats（手动压测用）：首屏加载 ms + 最近数据操作 ms */}
        {showPerfStats && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground shrink-0 tabular-nums">
            {perf.initialLoadMs !== null && (
              <span>首屏 {(perf.initialLoadMs).toFixed(0)}ms</span>
            )}
            {perf.lastRefreshMs !== null && (
              <>
                <span className="text-border/50">|</span>
                <span>最近操作 {(perf.lastRefreshMs).toFixed(0)}ms</span>
              </>
            )}
          </div>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Column visibility */}
        {columns_.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="inline-flex items-center justify-center rounded-md p-1.5 hover:bg-accent hover:text-accent-foreground"
                aria-label="列显示选择"
              >
                <Columns className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuLabel>显示列</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {columns_.map((col) => (
                <DropdownMenuCheckboxItem
                  key={col.id}
                  checked={col.getIsVisible()}
                  onCheckedChange={(checked) => col.toggleVisibility(checked)}
                >
                  {col.columnDef.header as string}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* Extra toolbar items */}
        {toolbarExtras}
      </div>

      {/* ── 表头（独立滚动同步） ── */}
      <div ref={headerRef} className="overflow-hidden border-b shrink-0">
        <div className="flex" style={{ height: rowHeight }}>
          {/* 行号列 */}
          <div
            className="shrink-0 border-r bg-muted/80 px-1 flex items-center text-[11px] font-medium text-muted-foreground"
            style={{ width: 48 }}
          >
            #
          </div>
          {visibleCols.map((col, colIdx) => {
            const sortState = table.getState().sorting.find((s) => s.id === col.id);
            const isNumeric = columnTypes[col.id] === "number";
            const filterVal = table.getState().columnFilters.find(
              (f) => f.id === col.id,
            )?.value;
            const stretch = stretchLastColumn && colIdx === visibleCols.length - 1;

            return (
              <div
                key={col.id}
                className={`border-r bg-muted/80 px-1 flex items-center gap-0.5 relative group ${
                  stretch ? "flex-1 min-w-0" : "shrink-0"
                }`}
                style={
                  stretch
                    ? { minWidth: col.getSize() }
                    : { width: col.getSize(), minWidth: col.getSize() }
                }
              >
                {/* 排序按钮 */}
                <button
                  className="flex items-center gap-0.5 hover:text-foreground transition-colors truncate min-w-0 flex-1"
                  onClick={() => toggleSort(col.id)}
                >
                  <span className="text-[11px] font-medium truncate">
                    {col.columnDef.header as string}
                  </span>
                  {sortState ? (
                    sortState.desc ? (
                      <ArrowDown className="h-3 w-3 shrink-0" />
                    ) : (
                      <ArrowUp className="h-3 w-3 shrink-0" />
                    )
                  ) : (
                    <ArrowUpDown className="h-3 w-3 shrink-0 opacity-20" />
                  )}
                </button>

                {/* 消费者提供的表头附加控件（additive）。VirtualTable 只让位，不认识语义。 */}
                {col.columnDef.meta?.headerExtras?.({ columnId: col.id, isNumeric })}

                {/* Filter popover */}
                <FilterPopover
                  columnLabel={col.columnDef.header as string}
                  filterType={isNumeric ? "text" : "multi-select"}
                  value={
                    (filterVal ?? (isNumeric ? "" : [])) as string | string[]
                  }
                  onChange={(newValue) => handleFilterChange(col.id, newValue)}
                  currentMode={
                    columnFilterModes[col.id] ??
                    (isNumeric ? "equals" : "contains")
                  }
                  modes={isNumeric ? NUMBER_FILTER_MODES : TEXT_FILTER_MODES}
                  onModeChange={(mode) => setColumnFilterMode(col.id, mode)}
                  uniqueValues={isNumeric ? undefined : fullUniqueValues[col.id]}
                />

                {/* 列宽拖拽手柄 */}
                <div
                  className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-primary/40 active:bg-primary/60 z-10 opacity-0 group-hover:opacity-100"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const startX = e.clientX;
                    const startWidth = col.getSize();
                    const handler = (me: globalThis.MouseEvent) => {
                      const diff = me.clientX - startX;
                      const cols: Record<string, number> = {};
                      cols[col.id] = Math.max(60, startWidth + diff);
                      table.setColumnSizing((prev) => ({ ...prev, ...cols }));
                    };
                    document.addEventListener("mousemove", handler);
                    document.addEventListener(
                      "mouseup",
                      () => document.removeEventListener("mousemove", handler),
                      { once: true },
                    );
                  }}
                />
              </div>
            );
          })}
          {/* 右侧填充（末列弹性时不需要） */}
          {!stretchLastColumn && <div className="flex-1 border-r bg-muted/80" />}
        </div>
      </div>

      {/* ── 虚拟滚动体 ── */}
      <div ref={measureRef} className="flex flex-1 min-h-0">
        <div
          ref={scrollRef}
          className="flex-1 overflow-x-auto overflow-y-hidden relative"
          onScroll={handleBodyScroll}
          onWheel={handleWheel}
        >
          {totalRows > 0 && (
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${wrapperTop}px)`,
              }}
            >
              {(() => {
                const items: React.ReactNode[] = [];
                for (let idx = rowStart; idx < rowEnd; idx++) {
                  const rowData = getRow(idx);
                  const isEven = idx % 2 === 0;
                  const isSelected = isRowSelected
                    ? rowData != null && isRowSelected(rowData)
                    : selectedRowIdx === idx;

                  items.push(
                    <div
                      key={idx}
                      className={`flex absolute left-0 right-0 border-b border-border/30 cursor-pointer ${
                        isSelected
                          ? "bg-primary/15 hover:bg-primary/20"
                          : isEven
                            ? "bg-background hover:bg-muted/40"
                            : "bg-muted/10 hover:bg-muted/40"
                      }`}
                      style={{
                        height: rowHeight,
                        top: (idx - rowStart) * rowHeight,
                      }}
                      onClick={() => handleRowClick(idx)}
                    >
                      {/* 行号 */}
                      <div
                        className="shrink-0 border-r px-1 flex items-center text-[11px] text-muted-foreground select-none"
                        style={{ width: 48 }}
                      >
                        {idx + 1}
                      </div>

                      {/* 单元格 */}
                      {visibleCols.map((col, colIdx) => {
                        const raw = rowData ? String(rowData[col.id] ?? "") : "";
                        const cellRenderer = col.columnDef.meta?.cellRenderer;
                        const stretch = stretchLastColumn && colIdx === visibleCols.length - 1;
                        return (
                          <div
                            key={col.id}
                            className={`border-r px-1 flex items-center text-xs truncate ${
                              stretch ? "flex-1 min-w-0" : "shrink-0"
                            }`}
                            style={
                              stretch
                                ? { minWidth: col.getSize() }
                                : { width: col.getSize(), minWidth: col.getSize() }
                            }
                          >
                            {rowData ? (
                              cellRenderer ? (
                                cellRenderer({ value: raw, row: rowData })
                              ) : (
                                <TruncatedWithTooltip maxWidth={col.getSize() - 8}>{raw}</TruncatedWithTooltip>
                              )
                            ) : (
                              <span className="text-muted-foreground/20 text-[10px]">
                                ...
                              </span>
                            )}
                          </div>
                        );
                      })}

                      {/* 右侧填充（末列弹性时不需要） */}
                      {!stretchLastColumn && <div className="flex-1 border-r" />}
                    </div>,
                  );
                }
                return items;
              })()}
            </div>
          )}

          {/* 加载指示器 */}
          {loadingPages.size > 0 && (
            <div className="flex items-center justify-center py-2 text-xs text-muted-foreground">
              <div className="animate-spin w-3 h-3 border-2 border-primary border-t-transparent rounded-full mr-2" />
              加载中...
            </div>
          )}
        </div>

        {/* 自定义滚动条 */}
        <CustomScrollbar
          totalHeight={totalRows * rowHeight}
          viewportHeight={viewportHeight}
          scrollTop={scrollTop}
          onScroll={setScrollTopRaf}
        />
      </div>
    </div>
  );
}

// ── Re-export hook ──

export { useVirtualTable, PAGE_SIZE_ALL_ROWS } from "./useVirtualTable";
export type {
  VirtualTableApi,
  VirtualTableOptions,
  VirtualTableInitialState,
  PageLoader,
  PageResult,
  SortSpec,
  FilterSpec,
  CellRenderer,
} from "./useVirtualTable";
