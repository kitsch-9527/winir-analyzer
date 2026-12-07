// ── 筛选对话框（仿 Windows「筛选当前日志」，设计文档第 4 节）──
// 9 组参数：记录时间 / 事件级别 / 事件日志 / 事件来源 / 事件 ID（Win 语法单框）/
// 任务类别 / 关键字 / 用户 / 计算机。全部条件 AND 组合。
// 下拉取值经 operator_filter_options（会话级缓存）；事件 ID 前端即时校验，
// 后端 parse_event_id_spec 为最终防线。工具栏全文搜索（search_text/search_mode）不归本框管。

import { useCallback, useEffect, useMemo, useState } from "react";
import type { EventsFilters, FilterOptions } from "~/pipelines/evtx-analysis";
import { getFilterOptions } from "~/pipelines/evtx-analysis";
import { EVTX_LEVELS, LEVEL_COLOR, LEVEL_ICON, LEVEL_NAME } from "~/lib/evtx-levels";
import { parseEventIdSpec, isEventIdSpecError } from "~/lib/event-id-spec";
import {
  TIME_PRESET_LABELS,
  datetimeLocalToSqlite,
  detectTimePreset,
  getTimeRange,
  sqliteToDatetimeLocal,
  type TimePreset,
} from "~/lib/evtx-time";

export interface FilterDialogProps {
  open: boolean;
  fileName: string;
  /** 当前已应用筛选（打开时回填） */
  filters: EventsFilters;
  sessionId: string;
  onApply: (filters: EventsFilters) => void;
  onClose: () => void;
}

// ── 会话级缓存：重分析 = 新 sessionId → 自动失效 ──

const filterOptionsCache = new Map<string, Promise<FilterOptions>>();

function loadFilterOptions(sessionId: string): Promise<FilterOptions> {
  let p = filterOptionsCache.get(sessionId);
  if (!p) {
    p = getFilterOptions(sessionId).catch((e: unknown) => {
      filterOptionsCache.delete(sessionId);
      throw e;
    });
    filterOptionsCache.set(sessionId, p);
  }
  return p;
}

// ── 表单状态 ──

interface FormState {
  timePreset: TimePreset;
  customStart: string; // datetime-local
  customEnd: string;
  levels: number[];
  channel: string;
  provider: string;
  eventIds: string;
  taskCategory: string;
  keywords: string;
  userName: string;
  computer: string;
}

function formFromFilters(filters: EventsFilters): FormState {
  const preset = detectTimePreset(filters.time_start, filters.time_end);
  return {
    timePreset: preset,
    customStart: sqliteToDatetimeLocal(filters.time_start),
    customEnd: sqliteToDatetimeLocal(filters.time_end),
    levels: filters.levels ?? [],
    channel: filters.channel ?? "",
    provider: filters.provider ?? "",
    eventIds: filters.event_ids ?? "",
    taskCategory: filters.task_category ?? "",
    keywords: filters.keywords ?? "",
    userName: filters.user_name ?? "",
    computer: filters.computer ?? "",
  };
}

const EMPTY_FORM: FormState = {
  timePreset: "all",
  customStart: "",
  customEnd: "",
  levels: [],
  channel: "",
  provider: "",
  eventIds: "",
  taskCategory: "",
  keywords: "",
  userName: "",
  computer: "",
};

// ── 可输入过滤的下拉（自由文本 + 候选列表）──

function ComboSelect({
  value,
  onChange,
  options,
  placeholder,
  loading,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; count: number }[];
  placeholder: string;
  loading?: boolean;
  disabled?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const suggestions = useMemo(() => {
    const q = value.trim().toLowerCase();
    const matched = q ? options.filter((o) => o.value.toLowerCase().includes(q)) : options;
    return matched.slice(0, 50);
  }, [options, value]);

  return (
    <div className="relative flex-1">
      <input
        type="text"
        value={value}
        disabled={disabled}
        placeholder={loading ? "加载中…" : placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="h-7 w-full rounded-md border border-border bg-background px-2 pr-6 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/10"
      />
      {value && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="清除"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange("")}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground hover:text-foreground"
        >
          ✕
        </button>
      )}
      {focused && !disabled && suggestions.length > 0 && (
        <ul className="absolute z-50 mt-0.5 max-h-52 w-full overflow-auto rounded-md border border-border bg-background py-1 shadow-lg">
          {suggestions.map((o) => (
            <li key={o.value}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(o.value);
                }}
                className="flex w-full items-center justify-between px-2 py-1 text-left text-xs hover:bg-accent"
              >
                <span className="truncate">{o.value}</span>
                <span className="ml-2 shrink-0 text-[10px] tabular-nums text-muted-foreground">
                  {o.count.toLocaleString()}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── 主组件 ──

export function FilterDialog({
  open,
  fileName,
  filters,
  sessionId,
  onApply,
  onClose,
}: FilterDialogProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [idError, setIdError] = useState<string | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  // 打开时回填 + 拉取下拉取值（会话级缓存）
  useEffect(() => {
    if (!open) return;
    setForm(formFromFilters(filters));
    setIdError(null);
    setTimeError(null);
    setOptionsError(null);
    setOptions(null);
    let cancelled = false;
    loadFilterOptions(sessionId)
      .then((o) => {
        if (!cancelled) setOptions(o);
      })
      .catch((e: unknown) => {
        if (!cancelled) setOptionsError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filters 只在打开瞬间做回填基准
  }, [open, sessionId]);

  // Esc = 取消
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const patch = useCallback((p: Partial<FormState>) => setForm((f) => ({ ...f, ...p })), []);

  const toggleLevel = useCallback((level: number) => {
    setForm((f) => ({
      ...f,
      levels: f.levels.includes(level)
        ? f.levels.filter((l) => l !== level)
        : [...f.levels, level].sort((a, b) => a - b),
    }));
  }, []);

  const handleClear = useCallback(() => setForm(EMPTY_FORM), []);

  const handleApply = useCallback(() => {
    // 事件 ID 语法校验（后端仍是最终防线）
    const spec = parseEventIdSpec(form.eventIds);
    if (isEventIdSpecError(spec)) {
      setIdError(spec.error);
      return;
    }
    setIdError(null);

    // 自定义时间先后校验
    let timeStart: string | undefined;
    let timeEnd: string | undefined;
    if (form.timePreset === "custom") {
      timeStart = form.customStart ? datetimeLocalToSqlite(form.customStart) : undefined;
      timeEnd = form.customEnd ? datetimeLocalToSqlite(form.customEnd) : undefined;
      if (timeStart && timeEnd && timeStart > timeEnd) {
        setTimeError("开始时间晚于结束时间");
        return;
      }
    } else {
      const r = getTimeRange(form.timePreset);
      timeStart = r.start;
      timeEnd = r.end;
    }
    setTimeError(null);

    onApply({
      ...filters, // 保留工具栏的 search_text / search_mode
      time_start: timeStart,
      time_end: timeEnd,
      levels: form.levels.length > 0 ? form.levels : undefined,
      event_ids: form.eventIds.trim() || undefined,
      channel: form.channel.trim() || undefined,
      provider: form.provider.trim() || undefined,
      task_category: form.taskCategory.trim() || undefined,
      keywords: form.keywords.trim() || undefined,
      user_name: form.userName.trim() || undefined,
      computer: form.computer.trim() || undefined,
    });
    onClose();
  }, [form, filters, onApply, onClose]);

  if (!open) return null;

  const customTime = form.timePreset === "custom";

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[7vh]"
      onMouseDown={onClose}
      data-testid="filter-dialog-overlay"
    >
      <div
        role="dialog"
        aria-label="筛选当前日志"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[480px] max-w-[94vw] overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        {/* 标题栏 */}
        <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
          <span className="text-sm font-semibold">筛选当前日志</span>
          <span className="text-[11px] text-muted-foreground">— {fileName}</span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="ml-auto rounded px-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            ✕
          </button>
        </div>

        {/* 页签（XML 为 v2 非目标，占位禁用） */}
        <div className="flex gap-0.5 px-4 pt-2.5">
          <span className="relative top-px rounded-t-md border border-b-0 border-border bg-background px-3.5 py-1 text-xs font-semibold">
            筛选器
          </span>
          <span
            className="cursor-not-allowed rounded-t-md border border-b-0 border-border bg-muted/40 px-3.5 py-1 text-xs text-muted-foreground/50"
            title="即将支持"
          >
            XML
          </span>
        </div>

        {/* 表单 */}
        <div className="flex flex-col gap-2 px-4 pb-2 pt-3">
          {/* 记录时间 */}
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">记录时间:</label>
            <select
              value={form.timePreset}
              onChange={(e) => patch({ timePreset: e.target.value as TimePreset })}
              className="h-7 max-w-[190px] flex-1 rounded-md border border-border bg-background px-1.5 text-xs outline-none focus:border-primary"
            >
              {(Object.keys(TIME_PRESET_LABELS) as TimePreset[]).map((p) => (
                <option key={p} value={p}>
                  {TIME_PRESET_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          {customTime && (
            <div className="flex items-center gap-2.5">
              <label className="w-[64px] shrink-0 text-xs text-muted-foreground">范围:</label>
              <div className="flex flex-1 items-center gap-1.5">
                <input
                  type="datetime-local"
                  value={form.customStart}
                  onChange={(e) => patch({ customStart: e.target.value })}
                  className="h-7 flex-1 rounded-md border border-border bg-background px-1.5 text-xs outline-none focus:border-primary"
                />
                <span className="text-xs text-muted-foreground">至</span>
                <input
                  type="datetime-local"
                  value={form.customEnd}
                  onChange={(e) => patch({ customEnd: e.target.value })}
                  className="h-7 flex-1 rounded-md border border-border bg-background px-1.5 text-xs outline-none focus:border-primary"
                />
              </div>
            </div>
          )}
          {timeError && <p className="ml-[74px] text-[11px] text-destructive">✕ {timeError}</p>}

          {/* 事件级别 */}
          <div className="flex items-start gap-2.5">
            <label className="w-[64px] shrink-0 pt-1 text-xs text-muted-foreground">事件级别:</label>
            <div className="grid flex-1 grid-cols-3 gap-x-2.5 gap-y-1">
              {([EVTX_LEVELS.CRITICAL, EVTX_LEVELS.ERROR, EVTX_LEVELS.VERBOSE, EVTX_LEVELS.WARNING, EVTX_LEVELS.INFORMATION] as number[]).map(
                (lv) => {
                  const checked = form.levels.includes(lv);
                  return (
                    <label key={lv} className="flex cursor-pointer items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleLevel(lv)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                      <span
                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[8px] font-bold text-white"
                        style={{ backgroundColor: LEVEL_COLOR[lv] }}
                      >
                        {LEVEL_ICON[lv]}
                      </span>
                      {LEVEL_NAME[lv]}
                    </label>
                  );
                },
              )}
            </div>
          </div>

          {/* 事件日志 / 来源 */}
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">事件日志:</label>
            <ComboSelect
              value={form.channel}
              onChange={(v) => patch({ channel: v })}
              options={options?.channels ?? []}
              loading={!options && !optionsError}
              placeholder="<所有日志>"
            />
          </div>
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">事件来源:</label>
            <ComboSelect
              value={form.provider}
              onChange={(v) => patch({ provider: v })}
              options={options?.providers ?? []}
              loading={!options && !optionsError}
              placeholder="<所有来源>"
            />
          </div>

          {/* 事件 ID（Win 语法单框） */}
          <div className="flex items-start gap-2.5">
            <label className="w-[64px] shrink-0 pt-1 text-xs text-muted-foreground">事件 ID:</label>
            <div className="flex-1">
              <input
                type="text"
                aria-label="事件 ID 筛选"
                value={form.eventIds}
                onChange={(e) => {
                  patch({ eventIds: e.target.value });
                  if (idError) setIdError(null);
                }}
                className={`h-7 w-full rounded-md border bg-background px-2 font-mono text-xs outline-none focus:ring-2 focus:ring-primary/10 ${
                  idError ? "border-destructive bg-destructive/5" : "border-border focus:border-primary"
                }`}
              />
              {idError ? (
                <p className="mt-0.5 text-[11px] text-destructive">✕ {idError}</p>
              ) : (
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  输入 ID 号和/或 ID 范围，使用逗号分隔。要排除条件，请先键入减号。例如 1,3,5-99,-76
                </p>
              )}
            </div>
          </div>

          {/* 任务类别 / 关键字 */}
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">任务类别:</label>
            <ComboSelect
              value={form.taskCategory}
              onChange={(v) => patch({ taskCategory: v })}
              options={options?.task_categories ?? []}
              loading={!options && !optionsError}
              placeholder="<所有类别>"
            />
          </div>
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">关键字:</label>
            <ComboSelect
              value={form.keywords}
              onChange={(v) => patch({ keywords: v })}
              options={options?.keywords ?? []}
              loading={!options && !optionsError}
              placeholder="<所有关键字>"
            />
          </div>

          {/* 用户 / 计算机 */}
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">用户:</label>
            <ComboSelect
              value={form.userName}
              onChange={(v) => patch({ userName: v })}
              options={options?.users ?? []}
              loading={!options && !optionsError}
              placeholder="<所有用户>"
            />
          </div>
          <div className="flex items-center gap-2.5">
            <label className="w-[64px] shrink-0 text-xs text-muted-foreground">计算机:</label>
            <ComboSelect
              value={form.computer}
              onChange={(v) => patch({ computer: v })}
              options={options?.computers ?? []}
              loading={!options && !optionsError}
              placeholder="<所有计算机>"
            />
          </div>

          {optionsError && (
            <p className="text-[11px] text-amber-600">⚠ 下拉取值加载失败（可手动输入精确值）：{optionsError}</p>
          )}
        </div>

        {/* 底部 */}
        <div className="flex items-center gap-2 px-4 pb-3.5 pt-2">
          <button
            type="button"
            onClick={handleClear}
            className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            清除(A)
          </button>
          <span className="flex-1" />
          <button
            type="button"
            onClick={handleApply}
            className="rounded-md bg-primary px-3.5 py-1 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            确定
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border px-3 py-1 text-xs transition-colors hover:bg-accent"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

export default FilterDialog;
