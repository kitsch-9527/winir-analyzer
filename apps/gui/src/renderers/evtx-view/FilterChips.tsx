// ── 筛选 chips 行：已生效筛选的可视化，逐个可移除 ──
// 仅在有筛选时渲染；移除 = 对应字段清空并重查询（index.tsx 合并 patch）。

import type { EventsFilters } from "~/pipelines/evtx-analysis";
import { levelName } from "~/lib/evtx-levels";
import { timeChipLabel } from "~/lib/evtx-time";

export interface FilterChip {
  key: string;
  label: string;
  title?: string;
  patch: Partial<EventsFilters>;
}

export function buildFilterChips(filters: EventsFilters): FilterChip[] {
  const chips: FilterChip[] = [];
  if (filters.search_text) {
    chips.push({
      key: "search_text",
      label: `全文: ${filters.search_text}`,
      title: filters.search_text,
      patch: { search_text: undefined },
    });
  }
  if (filters.levels?.length) {
    chips.push({
      key: "levels",
      label: `级别: ${filters.levels.map((l) => levelName(l)).join("+")}`,
      patch: { levels: undefined },
    });
  }
  if (filters.time_start || filters.time_end) {
    chips.push({
      key: "time",
      label: timeChipLabel(filters.time_start, filters.time_end),
      patch: { time_start: undefined, time_end: undefined },
    });
  }
  if (filters.event_data_fields?.length) {
    for (const f of filters.event_data_fields) {
      chips.push({
        key: `edf-${f.field}`,
        label: `${f.field}∈{${f.values.join(",")}}`,
        title: `EventData 字段 ${f.field} 取值 ${f.values.join(" / ")}`,
        patch: {
          event_data_fields: filters.event_data_fields.filter((x) => x.field !== f.field),
        },
      });
    }
  }
  if (filters.event_ids) {
    const v = filters.event_ids;
    chips.push({
      key: "event_ids",
      label: `事件 ID: ${v.length > 26 ? v.slice(0, 26) + "…" : v}`,
      title: v,
      patch: { event_ids: undefined },
    });
  }
  const simple: [keyof EventsFilters, string, string][] = [
    ["channel", "日志", "channel"],
    ["provider", "来源", "provider"],
    ["task_category", "类别", "task_category"],
    ["keywords", "关键字", "keywords"],
    ["user_name", "用户", "user_name"],
    ["computer", "计算机", "computer"],
  ];
  for (const [field, prefix, key] of simple) {
    const v = filters[field];
    if (typeof v === "string" && v) {
      chips.push({
        key,
        label: `${prefix}: ${v.length > 22 ? v.slice(0, 22) + "…" : v}`,
        title: v,
        patch: { [field]: undefined } as Partial<EventsFilters>,
      });
    }
  }
  return chips;
}

export interface FilterChipsProps {
  filters: EventsFilters;
  onRemove: (patch: Partial<EventsFilters>) => void;
  onClearAll: () => void;
}

export function FilterChips({ filters, onRemove, onClearAll }: FilterChipsProps) {
  const chips = buildFilterChips(filters);
  if (chips.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-muted/20 px-4 py-1.5">
      <span className="text-xs text-muted-foreground">已启用筛选：</span>
      {chips.map((chip) => (
        <span
          key={chip.key}
          title={chip.title}
          className="inline-flex max-w-[320px] items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
        >
          <span className="truncate">{chip.label}</span>
          <button
            type="button"
            aria-label={`移除筛选 ${chip.key}`}
            className="opacity-50 transition-opacity hover:opacity-100"
            onClick={() => onRemove(chip.patch)}
          >
            ✕
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="rounded-full border border-dashed border-border px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        清除全部
      </button>
    </div>
  );
}

export default FilterChips;
