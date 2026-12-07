// ── VirtualTable Hook ──
// 管理 TanStack Table 实例 + 分页懒加载 + 虚拟滚动状态
// 组件 <VirtualTable> 内部调用本 hook；**调用方优先用组件 props，不要直接持有返回的 api**
// （2026-09-18 起：`VirtualTableApi` 是组件内部面，仅为测试与少数高级用法保留导出）
//
// ── 重载契约（恒等式解耦）──
// loadPage 身份变化「不再」触发重查：循环结构性不可能（原先身份扩散是 OOM footgun）。
// 重载由三路显式信号驱动：
//   1) 内部表格状态（sorting / columnFilters / globalFilter）变化
//   2) options.reloadDeps 任一元素身份（Object.is）变化 —— 数据/外部依赖变化时
//   3) api.reload() 命令式（错误重试 / 手动重载），幂等
// loadPage 经 ref 读取：身份抖动无害，dev 下护栏告警提醒你 memo 化它（闭包新鲜度仍是好习惯）。

import { useState, useMemo, useRef, useCallback, useEffect, type ReactNode } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  type ColumnDef,
  type ColumnFiltersState,
  type SortingState,
  type Table,
  type RowData,
} from "@tanstack/react-table";
import { detectColumnType } from "./filter";

// ── 类型 ──

export interface SortSpec {
  column: string;
  direction: "asc" | "desc";
}

export interface FilterSpec {
  column: string;
  operator: string;
  value: string;
}

/** 自定义单元格渲染（additive，默认关）：消费者在 ColumnDef.meta.cellRenderer 提供 */
export type CellRenderer = (ctx: {
  value: string;
  row: Record<string, string>;
}) => ReactNode;

/**
 * 自定义**表头**附加控件（additive，默认关）：消费者在 ColumnDef.meta.headerExtras 提供。
 *
 * VirtualTable 只负责给它让位（渲染在「列名 + 排序」与「筛选漏斗」之间），
 * **不认识它的语义**——渲染器自己的领域知识（如 sqlite 的时间戳开关）留在渲染器里。
 */
export type HeaderExtras = (ctx: {
  columnId: string;
  isNumeric: boolean;
}) => ReactNode;

// 模块增强：让 ColumnDef.meta.{cellRenderer,headerExtras} 可被 VirtualTable 读取
// (TValue 参数名须与 @tanstack/react-table 声明一致，故保留并禁 lint)
declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    cellRenderer?: CellRenderer;
    headerExtras?: HeaderExtras;
  }
}

export interface PageResult {
  rows: Record<string, string>[];
  total: number;
}

export type PageLoader = (
  offset: number,
  limit: number,
  sorts: SortSpec[],
  filters: FilterSpec[],
  globalSearch?: string,
) => Promise<PageResult>;

export interface VirtualTableApi {
  /** TanStack Table 实例（调用方可直接操控排序/筛选/列宽等） */
  table: Table<Record<string, string>>;
  /** 总行数 */
  totalRows: number;
  /** 按虚拟索引取行数据 */
  getRow: (index: number) => Record<string, string> | null;
  /** 正在加载的分页集合 */
  loadingPages: Set<number>;
  /** 行高（px） */
  rowHeight: number;

  // ── 虚拟滚动 ──
  scrollTop: number;
  setScrollTop: (v: number) => void;
  viewportHeight: number;
  setViewportHeight: (v: number) => void;

  // ── 列信息 ──
  columnTypes: Record<string, "text" | "number">;
  fullUniqueValues: Record<string, Map<string, number>>;

  // ── 筛选模式（FilterPopover 需要）──
  columnFilterModes: Record<string, string>;
  setColumnFilterMode: (col: string, mode: string) => void;

  // ── 选中行 ──
  selectedRowIdx: number | null;
  setSelectedRowIdx: (idx: number | null) => void;

  // ── 重载（命令式一端）──
  /**
   * 幂等、身份恒定。以「当前内部状态 + reloadDeps」重查 page 0。
   * 错误态下是「重试」的唯一入口；错误在下一次任意重载/状态变化时清除。
   */
  reload: () => void;

  // ── 状态 ──
  error: string | null;
  isInitialLoading: boolean;

  /** 性能观测（showPerfStats 用）：首屏加载 ms + 最近一次数据操作 ms */
  perf: { initialLoadMs: number | null; lastRefreshMs: number | null };
}

// ── 选项 ──

export interface VirtualTableInitialState {
  globalFilter?: string;
  sorting?: SortingState;
  columnFilters?: ColumnFiltersState;
  columnVisibility?: Record<string, boolean>;
  columnSizing?: Record<string, number>;
  columnFilterModes?: Record<string, string>;
}

export interface VirtualTableOptions {
  pageSize?: number;
  rowHeight?: number;
  initialState?: VirtualTableInitialState;
  /**
   * 数据依赖（声明式重载信号）。
   *
   * 任一元素身份（Object.is）变化 → 重新查询 page 0。
   * 内部以 ...spread 拆进 effect deps：外层新数组不误触发，只有元素身份算数，
   * 所以 `reloadDeps={[rowData]}` 这种内联数组也安全。
   *
   * 契约（只此一条）：reloadDeps = 你的 loadPage 闭包读取的、且不在五个参数
   * （offset/limit/sorts/filters/globalSearch）里的全部外部值 —— 通常是已持状态
   * （rowData、filters、fileRows…）。其元素须身份稳定，除非数据真变了。
   *
   * loadPage 身份变化不再触发重查 —— 恒等式从此与重载解耦。
   */
  reloadDeps?: unknown[];
}

/** 每次刷新入口最多排空多少轮「排队中的最新重载」（自喂式 reloadDeps 抖动的排水桶上限） */
const MAX_QUEUE_DRAIN = 8;

/**
 * 不分页的 pageSize：把整份数据当作一页（page 0）放进缓存。
 * 配合 loadPage 返回全量行（slice 自然截到数组末尾），虚拟滚动仍按窗口渲染，
 * 但 `getRow` 对任意下标都能命中，滚动即可到达任意行。
 * 用于 CSV 数据视图需要「显示全部」、不需要 500 行/页分块的场景。
 */
export const PAGE_SIZE_ALL_ROWS = Number.MAX_SAFE_INTEGER;

// ── Hook ──

export function useVirtualTable(
  columns: ColumnDef<Record<string, string>>[],
  loadPage: PageLoader,
  options: VirtualTableOptions = {},
): VirtualTableApi {
  const {
    pageSize = 500,
    rowHeight = 28,
    initialState = {},
    reloadDeps = [],
  } = options;
  const {
    globalFilter: initialGlobalFilter = "",
    sorting: initialSorting = [],
    columnFilters: initialColumnFilters = [],
    columnVisibility: initialColumnVisibility = {},
    columnSizing: initialColumnSizing = {},
    columnFilterModes: initialColumnFilterModes = {},
  } = initialState;

  // ── 命令式重载版本号 ──

  const [reloadVersion, setReloadVersion] = useState(0);

  // ── TanStack Table 状态 ──

  const [sorting, setSorting] = useState<SortingState>(initialSorting);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(initialColumnFilters);
  const [globalFilter, setGlobalFilter] = useState(initialGlobalFilter);
  const [columnSizing, setColumnSizing] = useState<Record<string, number>>(initialColumnSizing);
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>(initialColumnVisibility);
  const [columnFilterModes, setColumnFilterModes] = useState<Record<string, string>>(initialColumnFilterModes);

  // ── 分页缓存 ──

  const [pageCache, setPageCache] = useState<Map<number, Record<string, string>[]>>(new Map());
  const [loadingPages, setLoadingPages] = useState<Set<number>>(new Set());
  const [totalRows, setTotalRows] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [perf, setPerf] = useState<{ initialLoadMs: number | null; lastRefreshMs: number | null }>({
    initialLoadMs: null,
    lastRefreshMs: null,
  });

  const loadingPagesRef = useRef<Set<number>>(new Set());
  const pageCacheRef = useRef(pageCache);
  pageCacheRef.current = pageCache;

  // ── 虚拟滚动 ──

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  // ── 选中行 ──

  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);

  // ── Refs 避免异步闭包过期 ──

  const sortingRef = useRef(sorting);
  sortingRef.current = sorting;
  const columnFiltersRef = useRef(columnFilters);
  columnFiltersRef.current = columnFilters;
  const globalFilterRef = useRef(globalFilter);
  globalFilterRef.current = globalFilter;

  // loadPage 经 ref 读取：重载 effect 与其身份解耦 —— 身份抖动无害且不可能循环。
  const loadPageRef = useRef(loadPage);
  loadPageRef.current = loadPage;

  // ── 刷新纪元（陈旧写入丢弃）+ 重载合并（1 在途 + ≤MAX_QUEUE_DRAIN 排队，latest-wins）──

  const epochRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const pendingReloadRef = useRef(false);
  const warnedDepsRef = useRef(false);
  const reloadRunRef = useRef(0);

  // ── 内部分页加载 ──

  const loadPageInternal = useCallback(
    async (pageIdx: number, epoch = epochRef.current) => {
      if (loadingPagesRef.current.has(pageIdx)) return;
      loadingPagesRef.current.add(pageIdx);
      setLoadingPages((prev) => new Set(prev).add(pageIdx));

      try {
        const sorts: SortSpec[] = sortingRef.current.map((s) => ({
          column: s.id,
          direction: s.desc ? "desc" : "asc",
        }));
        const filters: FilterSpec[] = [];
        for (const f of columnFiltersRef.current) {
          if (typeof f.value === "string" && f.value) {
            filters.push({ column: f.id, operator: "contains", value: f.value });
          } else if (Array.isArray(f.value)) {
            for (const v of f.value) {
              if (typeof v === "string") {
                filters.push({ column: f.id, operator: "equals", value: v });
              }
            }
          }
        }

        const result = await loadPageRef.current(
          pageIdx * pageSize,
          pageSize,
          sorts,
          filters,
          globalFilterRef.current || undefined,
        );

        // 刷新期间有更新的纪元接管（新 sort/filter/data/reload）→ 丢弃这次陈旧写入
        if (epoch !== epochRef.current) return;

        setPageCache((prev) => {
          const next = new Map(prev);
          next.set(pageIdx, result.rows);
          return next;
        });

        if (pageIdx === 0) {
          setTotalRows(result.total);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (epoch === epochRef.current) {
          console.error(`[VirtualTable] loadPage(${pageIdx}) error:`, msg);
          setError(msg);
        }
      } finally {
        loadingPagesRef.current.delete(pageIdx);
        setLoadingPages((prev) => {
          const next = new Set(prev);
          next.delete(pageIdx);
          return next;
        });
      }
    },
    [pageSize],
  );

  // ── 刷新/重置（合并版：1 在途 + ≤MAX_QUEUE_DRAIN 排队，latest-wins）──
  // 刷新在途时再来的重载请求不另起刷新，置 pending 等待排空——既防陈旧覆盖，
  // 又给「reloadDeps 每渲染都变」的自喂式抖动上了排水桶（不会无限并发查询）。

  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) {
      pendingReloadRef.current = true; // 合并：最新随后以最新状态重跑
      return;
    }
    refreshInFlightRef.current = true;
    try {
      let passes = 0;
      do {
        pendingReloadRef.current = false;

        // ── 单次刷新体 ──
        epochRef.current += 1;
        const epoch = epochRef.current;
        setError(null);
        loadingPagesRef.current.clear();
        setLoadingPages(new Set());
        setPageCache(new Map());
        setSelectedRowIdx(null);
        setScrollTop(0);
        setIsInitialLoading(true);
        const start = performance.now();
        await loadPageInternal(0, epoch);
        const ms = performance.now() - start;
        setIsInitialLoading(false);
        setPerf((prev) => ({
          initialLoadMs: prev.initialLoadMs ?? ms,
          lastRefreshMs: ms,
        }));

        passes += 1;
      } while (pendingReloadRef.current && passes < MAX_QUEUE_DRAIN);

      if (pendingReloadRef.current && !warnedDepsRef.current) {
        warnedDepsRef.current = true;
        console.warn(
          "[useVirtualTable] reloadDeps 元素身份在每次渲染都变（reloadDeps 抖动）——连续重载已被排水上限拦下。" +
            "修复：元素用 memo 化引用，或只在数据/筛选变更处换元素。",
        );
      }
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [loadPageInternal]);

  // ── 重载 effect：内部状态 / reloadDeps / reload() 变化 → 重查 page 0 ──

  const prevFpRef = useRef<string | null>(null);
  const snapshotKey = (): string =>
    JSON.stringify([sorting, columnFilters, globalFilter, reloadVersion]);

  useEffect(() => {
    reloadRunRef.current += 1;
    const fp = snapshotKey();
    const onlyDepsMoved = fp === prevFpRef.current;
    prevFpRef.current = fp;
    if (onlyDepsMoved && refreshInFlightRef.current) {
      // 刷新在途时的 reloadDeps 变化 → 合并且等待最新重跑（latest-wins）
      pendingReloadRef.current = true;
      return;
    }
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorting, columnFilters, globalFilter, reloadVersion, ...reloadDeps, refresh]);

  // refresh 身份恒定（依赖链: refresh → loadPageInternal → [pageSize]），
  // 上面的 ...spread 是 eslint 无法静态追踪的：reloadDeps 元素身份只被 Object.is 比较。

  // ── dev 护栏：loadPage 身份变化但本轮未发生重载 → 提醒 memo 化 ──
  // 永不 setState → 永不引发重渲 → 自身不可能循环。（prod build 被 Vite 常量折叠裁掉）

  const prevLoadPageRef = useRef(loadPage);
  const prevRanRef = useRef(0);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    if (loadPageRef.current !== prevLoadPageRef.current) {
      if (reloadRunRef.current === prevRanRef.current) {
        console.warn(
          "[useVirtualTable] loadPage 身份变化但本轮没有重载。若这是数据/筛选变化，请加入 options.reloadDeps；" +
            "若只是想 memo 化 loadPage，这是无害的（身份抖动已与重载解耦），但闭包新鲜度仍是好习惯。",
        );
      }
      prevLoadPageRef.current = loadPageRef.current;
    }
    prevRanRef.current = reloadRunRef.current;
  });

  const reload = useCallback(() => {
    setReloadVersion((v) => v + 1);
  }, []);

  // ── TanStack Table ──

  const table = useReactTable({
    columns,
    data: [], // 不传行数据 — 通过 getRow 手动渲染
    state: { sorting, columnFilters, globalFilter, columnSizing, columnVisibility },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: setColumnVisibility,
    enableColumnResizing: true,
    columnResizeMode: "onChange",
    manualSorting: true,
    manualFiltering: true,
    getCoreRowModel: getCoreRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    debugTable: false,
  });

  // ── getRow：从分页缓存查行 ──

  const getRow = useCallback(
    (index: number): Record<string, string> | null => {
      const pageIdx = Math.floor(index / pageSize);
      const rowInPage = index % pageSize;
      return pageCacheRef.current.get(pageIdx)?.[rowInPage] ?? null;
    },
    [pageSize],
  );

  // ── 稳定列签名：getAllLeafColumns() 每次调用都返回新数组，
  // 拿它当 memo 依赖会让两个全量扫描在每次渲染（含滚动帧）重跑 → O(rows)/frame。
  // 锚定到列 id 串：滚动渲染不再重扫，只有列集合 / pageCache 变才重算。

  const columnIdsKey = useMemo(() => columns.map((c) => c.id).join("\u0000"), [columns]);

  // ── 列类型自动检测 ──

  const columnTypes = useMemo<Record<string, "text" | "number">>(() => {
    const types: Record<string, "text" | "number"> = {};
    const cols = table.getAllLeafColumns();
    for (const col of cols) {
      const samples: string[] = [];
      const firstPage = pageCacheRef.current.get(0);
      if (firstPage) {
        for (let i = 0; i < Math.min(20, firstPage.length); i++) {
          samples.push(firstPage[i]?.[col.id] ?? "");
        }
      }
      types[col.id] = detectColumnType(samples);
    }
    return types;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnIdsKey, pageCache]);

  // ── 全量唯一值（从已加载分页扫描）──

  const fullUniqueValues = useMemo<Record<string, Map<string, number>>>(() => {
    const map: Record<string, Map<string, number>> = {};
    const cols = table.getAllLeafColumns();
    for (const col of cols) map[col.id] = new Map();

    for (const [, pageRows] of pageCache) {
      for (const row of pageRows) {
        for (const col of cols) {
          const val = row[col.id] ?? "";
          map[col.id].set(val, (map[col.id].get(val) ?? 0) + 1);
        }
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnIdsKey, pageCache]);

  // ── 设置筛选模式 ──

  const setColumnFilterMode = useCallback((col: string, mode: string) => {
    setColumnFilterModes((prev) => ({ ...prev, [col]: mode }));
  }, []);

  // ── 自动加载可见分页（滚动时触发）──

  const OVERSCAN_ROWS = 60;
  const firstIdx = Math.max(0, Math.floor(scrollTop / rowHeight));
  const visCount = Math.ceil((viewportHeight + 1) / rowHeight);
  const rowStart = firstIdx - OVERSCAN_ROWS;
  const rowEnd = firstIdx + visCount + OVERSCAN_ROWS + 1;
  const startPage = rowStart >= 0 ? Math.floor(rowStart / pageSize) : 0;

  useEffect(() => {
    if (totalRows === 0) return;
    const endPage = Math.floor(Math.min(totalRows - 1, Math.max(0, rowEnd - 1)) / pageSize);
    const epoch = epochRef.current;
    for (let p = startPage; p <= endPage; p++) {
      if (!pageCacheRef.current.has(p)) {
        loadPageInternal(p, epoch);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTop, viewportHeight, totalRows, loadPageInternal, pageSize]);

  return {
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
    reload,
    error,
    isInitialLoading,
    perf,
  };
}