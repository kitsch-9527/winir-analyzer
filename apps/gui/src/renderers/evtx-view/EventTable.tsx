// ── EVTX 事件表格（VirtualTable 基座）──
// 已从 AG Grid 迁移到 components/VirtualTable。
// 数据经 queryEvents 按 (offset, limit, sort, search) 分页查询；
// 级别列用 meta.cellRenderer 画彩色圆点 / 着色名（自定义单元格渲染能力）。

import { useCallback, useMemo } from "react";
import type { EventsFilters } from "~/pipelines/evtx-analysis";
import { queryEvents } from "~/pipelines/evtx-analysis";
import { levelColor, levelIcon, levelName } from "~/lib/evtx-levels";
import {
  VirtualTable,
  type CellRenderer,
  type PageLoader,
} from "~/components/VirtualTable";

export interface EventTableProps {
  /** Operator session id (analysis DB resolved server-side) */
  sessionId: string;
  /** FilterSidebar 的既有筛选（search_text / levels / 时间范围等），变化触发重新查询 */
  filters: EventsFilters;
  onEventSelect: (eventId: number) => void;
  /** 当前详情面板对应的事件——选中行高亮按事件身份（event_record_id）跟随，
   *  排序/翻页后高亮停在正确的事件上；null/undefined 时无高亮 */
  selectedEventId?: number | null;
  /** 汇报最新 total（供 EventToolbar 显示事件总数） */
  onTotalChange?: (total: number) => void;
}

const PAGE_SIZE = 100;

// ── Level 图标/颜色（共享常量：~/lib/evtx-levels，「信息」= 4）──

/** 级别列：圆点图标 + 着色名（合并显示，替代旧的两列） */
const renderLevelCell: CellRenderer = ({ row }) => {
  const level = Number(row.level);
  const has = Number.isFinite(level);
  const name = row.level_name || levelName(has ? level : undefined);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        style={{
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          width: 16, height: 16, borderRadius: "50%",
          fontSize: 9, fontWeight: 700, color: "#fff",
          backgroundColor: levelColor(has ? level : undefined),
          flexShrink: 0,
        }}
      >
        {levelIcon(has ? level : undefined)}
      </span>
      <span
        className="truncate"
        style={{ color: levelColor(has ? level : undefined) }}
        title={name}
      >
        {name}
      </span>
    </span>
  );
};

// ── Component ──

export function EventTable({
  sessionId,
  filters,
  onEventSelect,
  selectedEventId,
  onTotalChange,
}: EventTableProps) {
  // 列模型固定（身份稳定）。级别=图标+着色名合并单列；描述/用户/计算机为信息列，
  // 描述居末列弹性铺满（stretchLastColumn）。列显隐走 VirtualTable「列显示」菜单。
  const columns = useMemo(
    () => [
      {
        id: "level",
        accessorKey: "level",
        header: "级别",
        size: 96,
        minSize: 80,
        maxSize: 150,
        enableSorting: true,
        meta: { cellRenderer: renderLevelCell },
      },
      { id: "timestamp", accessorKey: "timestamp", header: "时间", size: 170, minSize: 140, maxSize: 260, enableSorting: true },
      { id: "provider_name", accessorKey: "provider_name", header: "Provider", size: 190, minSize: 150, maxSize: 400, enableSorting: true },
      { id: "event_id", accessorKey: "event_id", header: "EventID", size: 75, minSize: 60, maxSize: 120, enableSorting: true },
      { id: "task_category", accessorKey: "task_category", header: "类别", size: 100, minSize: 80, maxSize: 220, enableSorting: true },
      { id: "user_name", accessorKey: "user_name", header: "用户", size: 120, minSize: 90, maxSize: 240, enableSorting: true },
      { id: "computer", accessorKey: "computer", header: "计算机", size: 130, minSize: 100, maxSize: 280, enableSorting: true },
      // 描述不参与排序（长文本），末列弹性铺满
      { id: "message", accessorKey: "message", header: "描述", size: 260, minSize: 160, enableSorting: false },
    ],
    [],
  );

  // ── PageLoader：直连 queryEvents（offset/limit/sort/search 分页）──

  const loadPage = useCallback<PageLoader>(
    async (offset, limit, sorts, _filters, globalSearch) => {
      const searchActive = globalSearch && globalSearch.length > 0;
      const f: EventsFilters = searchActive
        ? { ...filters, search_text: globalSearch, search_mode: filters.search_mode ?? "AND" }
        : filters;
      const sort = sorts[0];
      // 前端时间列 id 是 timestamp,后端 DB 列/排序白名单是 event_time——
      // 不映射的话点「时间」表头必报「不允许的排序列」(迁移计划 T3.1 修复)。
      const sortField =
        sort?.column === "timestamp" ? "event_time" : (sort?.column ?? "event_record_id");

      const result = await queryEvents(sessionId, {
        offset,
        limit,
        sort_field: sortField,
        sort_order: sort?.direction ?? "desc",
        filters: Object.keys(f).length > 0 ? f : null,
      });

      onTotalChange?.(result.total);
      const rows = result.events.map((e) => ({
        event_record_id: String(e.event_record_id),
        timestamp: e.timestamp ?? "",
        provider_name: e.provider_name ?? "",
        event_id: e.event_id != null ? String(e.event_id) : "",
        level: e.level != null ? String(e.level) : "",
        level_name: e.level_name ?? "",
        task_category: e.task_category ?? "",
        user_name: e.user_name ?? "",
        computer: e.computer ?? "",
        message: e.message ?? "",
      }));
      return { rows, total: result.total };
    },
    [sessionId, filters, onTotalChange],
  );

  return (
    <VirtualTable
      columns={columns}
      loadPage={loadPage}
      pageSize={PAGE_SIZE}
      rowHeight={30}
      // 全文搜索收敛到 EventToolbar（避免双入口），计数由工具栏显示
      hideToolbarSearch
      // 末列（类别）弹性铺满，消除右侧空白
      stretchLastColumn
      // 外部筛选 / 重分析换库 → 重查（恒等式已与 loadPage 解耦）
      reloadDeps={[sessionId, filters]}
      emptyText="无匹配事件"
      loadingText="加载中..."
      onRowClick={(row) => {
        const id = Number(row.event_record_id);
        if (Number.isFinite(id)) onEventSelect(id);
      }}
      // 选中行高亮按事件身份（详情面板正在展示的那条），不随行位置漂移
      isRowSelected={
        selectedEventId != null
          ? (row) => row.event_record_id === String(selectedEventId)
          : undefined
      }
      className="flex-1 min-h-0"
    />
  );
}

export default EventTable;