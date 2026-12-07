// ── Excel 风格 Filter 模式定义 ──
// 参考 MRT mrtFilterOptions，适配 shadcn/ui

import * as React from "react";
import { useState } from "react";
import { Check, X, Filter, Search } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import { Badge } from "~/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/ui/popover";
import { cn } from "~/lib/utils";

export interface FilterModeDef {
  value: string;
  label: string;
  symbol: string;
  divider?: boolean;
}

// 文本列可用的筛选模式
export const TEXT_FILTER_MODES: FilterModeDef[] = [
  { value: "contains", label: "包含", symbol: "*" },
  { value: "equals", label: "等于", symbol: "=" },
  { value: "notEquals", label: "不等于", symbol: "≠" },
  { value: "startsWith", label: "开头是", symbol: "a" },
  { value: "endsWith", label: "结尾是", symbol: "z" },
];

// 数字列可用的筛选模式
export const NUMBER_FILTER_MODES: FilterModeDef[] = [
  { value: "equals", label: "等于", symbol: "=" },
  { value: "notEquals", label: "不等于", symbol: "≠" },
  { value: "greaterThan", label: "大于", symbol: ">" },
  { value: "greaterThanOrEqualTo", label: "大于等于", symbol: "≥" },
  { value: "lessThan", label: "小于", symbol: "<" },
  { value: "lessThanOrEqualTo", label: "小于等于", symbol: "≤" },
  { value: "between", label: "介于", symbol: "⇿" },
];

export interface FilterModeMenuProps {
  modes: FilterModeDef[];
  currentMode: string;
  onSelect: (value: string) => void;
}

// ── FilterTextField ──

export interface SelectOption {
  value: string;
  label: string;
}

export interface FilterTextFieldProps {
  filterVariant: "text" | "select" | "multi-select";
  value: string | string[];
  onChange: (value: string | string[]) => void;
  columnLabel: string;
  selectOptions?: SelectOption[];
  currentMode?: string;
  modes?: FilterModeDef[];
  onModeChange?: (mode: string) => void;
  uniqueValues?: Map<string, number>;
}

export function FilterTextField({
  filterVariant,
  value,
  onChange,
  columnLabel,
  selectOptions,
  currentMode,
  modes,
  onModeChange,
  uniqueValues,
}: FilterTextFieldProps) {
  const hasValue = Array.isArray(value) ? value.length > 0 : value.length > 0;
  const [searchText, setSearchText] = useState("");

  const handleClear = () => {
    onChange(Array.isArray(value) ? [] : "");
  };

  // ── 多选（checkbox 列表 + 计数）──
  if (filterVariant === "multi-select" && uniqueValues) {
    const selected = value as string[];
    const entries = Array.from(uniqueValues.entries());
    const filtered = searchText
      ? entries.filter(([v]) => v.toLowerCase().includes(searchText.toLowerCase()))
      : entries;
    filtered.sort((a, b) => b[1] - a[1]);

    // 性能保护：无搜索时最多显示 TOP 1000 条
    const MAX_VISIBLE = 1000;
    const capped = !searchText && filtered.length > MAX_VISIBLE;
    const displayItems = capped ? filtered.slice(0, MAX_VISIBLE) : filtered;

    const toggle = (val: string) => {
      const next = selected.includes(val)
        ? selected.filter((v) => v !== val)
        : [...selected, val];
      onChange(next);
    };

    const selectAll = () => onChange(entries.map(([v]) => v));
    const clearAll = () => onChange([]);

    return (
      <div className="flex flex-col gap-1">
        {/* 搜索框 */}
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
          <Input
            placeholder="搜索值..."
            className="h-7 pl-6 text-xs"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        {/* 全选 / 清除 */}
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 text-[11px] px-1.5" onClick={selectAll}>
            全选
          </Button>
          <Button variant="ghost" size="sm" className="h-6 text-[11px] px-1.5" onClick={clearAll}>
            清除
          </Button>
          <Badge variant="outline" className="ml-auto text-[10px] tabular-nums h-4 px-1">
            {selected.length}/{entries.length}
          </Badge>
        </div>

        {/* 复选框列表 */}
        <div className="max-h-40 overflow-auto border rounded-md p-1">
          {displayItems.length === 0 ? (
            <div className="text-[11px] text-muted-foreground text-center py-4">
              无匹配值
            </div>
          ) : (
            displayItems.map(([val, count]) => (
              <label
                key={val}
                className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-accent cursor-pointer text-[11px]"
              >
                <input
                  type="checkbox"
                  className="h-3 w-3 accent-primary"
                  checked={selected.includes(val)}
                  onChange={() => toggle(val)}
                  aria-label={val}
                />
                <span className="flex-1 truncate">{val || "(空)"}</span>
                <span className="text-muted-foreground tabular-nums shrink-0">{count}</span>
              </label>
            ))
          )}
          {capped && (
            <div className="text-[10px] text-muted-foreground text-center py-1 border-t mt-1">
              还有 {filtered.length - MAX_VISIBLE} 个值，输入搜索查找
            </div>
          )}
        </div>
      </div>
    );
  }

  if (filterVariant === "select") {
    return (
      <select
        className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 py-1 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        value={value as string}
        onChange={(e) => onChange(e.target.value)}
        aria-label={columnLabel}
      >
        <option value="">{columnLabel}</option>
        {selectOptions?.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  const showModeSwitch = !!(modes && currentMode && onModeChange);

  // between 模式 → 范围输入
  if (currentMode === "between" || currentMode === "betweenInclusive") {
    const rangeValue = Array.isArray(value) ? value : ["", ""];
    return (
      <div className="flex items-start gap-1">
        {showModeSwitch && (
          <FilterModeMenu
            modes={modes}
            currentMode={currentMode}
            onSelect={onModeChange}
          />
        )}
        <div className="flex-1">
          <FilterRangeFields
            value={[rangeValue[0] ?? "", rangeValue[1] ?? ""]}
            onChange={(nv) => onChange(nv)}
            columnLabel={columnLabel}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1">
      {showModeSwitch && (
        <FilterModeMenu
          modes={modes}
          currentMode={currentMode}
          onSelect={onModeChange}
        />
      )}
      <div className="relative flex-1">
        <Input
          placeholder={columnLabel}
          value={value as string}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 pr-6 text-xs"
        />
        {hasValue && (
          <Button
            variant="ghost"
            size="sm"
            className="absolute right-0 top-0 h-8 w-6 p-0 hover:bg-transparent"
            onClick={handleClear}
            aria-label="清除筛选"
          >
            <X className="h-3 w-3 text-muted-foreground" />
          </Button>
        )}
      </div>
    </div>
  );
}

// ── FilterRangeFields ──

export interface FilterRangeFieldsProps {
  value: [string, string];
  onChange: (value: [string, string]) => void;
  columnLabel: string;
}

export function FilterRangeFields({
  value,
  onChange,
  columnLabel,
}: FilterRangeFieldsProps) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Input
        placeholder="最小"
        value={value[0]}
        onChange={(e) => onChange([e.target.value, value[1]])}
        className="h-8 text-xs"
        aria-label={`${columnLabel} 最小值`}
      />
      <Input
        placeholder="最大"
        value={value[1]}
        onChange={(e) => onChange([value[0], e.target.value])}
        className="h-8 text-xs"
        aria-label={`${columnLabel} 最大值`}
      />
    </div>
  );
}

// ── FilterPopover ──

export interface FilterPopoverProps {
  columnLabel: string;
  filterType: "text" | "select" | "multi-select" | "range";
  value: string | string[] | [string, string];
  onChange: (value: string | string[] | [string, string]) => void;
  selectOptions?: SelectOption[];
  currentMode?: string;
  modes?: FilterModeDef[];
  onModeChange?: (mode: string) => void;
  uniqueValues?: Map<string, number>;
}

export function FilterPopover({
  columnLabel,
  filterType,
  value,
  onChange,
  selectOptions,
  currentMode,
  modes,
  onModeChange,
  uniqueValues,
}: FilterPopoverProps) {
  const hasValue = Array.isArray(value)
    ? value.length > 0 && value.some((v) => v !== "")
    : value.length > 0;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          aria-label={`筛选 ${columnLabel}`}
          className={cn(
            "inline-flex items-center justify-center rounded p-0.5",
            "hover:bg-accent hover:text-accent-foreground",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "transition-colors",
            hasValue
              ? "text-primary"
              : "text-muted-foreground/60",
          )}
        >
          <Filter className="h-3 w-3" fill={hasValue ? "currentColor" : "none"} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4}>
        <div className="text-xs font-medium text-muted-foreground mb-2">
          {columnLabel}
        </div>
        {filterType === "range" ? (
          <FilterRangeFields
            value={value as [string, string]}
            onChange={onChange}
            columnLabel={columnLabel}
          />
        ) : (
          <FilterTextField
            filterVariant={filterType as "text" | "select" | "multi-select"}
            value={value as string | string[]}
            onChange={onChange}
            columnLabel={columnLabel}
            selectOptions={selectOptions}
            currentMode={currentMode}
            modes={modes}
            onModeChange={onModeChange}
            uniqueValues={uniqueValues}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

// ── detectColumnType ──
// 根据样本数据检测列类型（纯函数）

export function detectColumnType(samples: string[]): "text" | "number" {
  if (samples.length === 0) return "text";
  let numericCount = 0;
  for (const s of samples) {
    if (s !== "" && !Number.isNaN(Number(s))) {
      numericCount++;
    }
  }
  // 超过半数算 numeric
  return numericCount > samples.length / 2 ? "number" : "text";
}

// ── ColumnFilterInfo ──
// 根据 column 配置推断当前 filter 类型（纯函数）

export interface ColumnFilterConfig {
  filterVariant?: string;
  filterFn?: string;
}

export interface ColumnFilterInfo {
  isRangeFilter: boolean;
  isTextboxFilter: boolean;
  isSelectFilter: boolean;
  isMultiSelectFilter: boolean;
  isDateFilter: boolean;
  isAutocompleteFilter: boolean;
}

export function getColumnFilterInfo(config: ColumnFilterConfig): ColumnFilterInfo {
  const { filterVariant, filterFn } = config;

  const isDateFilter = !!(
    filterVariant?.startsWith("date") || filterVariant?.startsWith("time")
  );
  const isAutocompleteFilter = filterVariant === "autocomplete";
  const isRangeFilter =
    filterVariant?.includes("range") ||
    ["between", "betweenInclusive", "inNumberRange"].includes(filterFn ?? "");
  const isSelectFilter = filterVariant === "select";
  const isMultiSelectFilter = filterVariant === "multi-select";
  // 只有在未明确指定 variant 或指定为 text/autocomplete 时才是 textbox
  const isTextboxFilter =
    filterVariant === "text" ||
    filterVariant === "autocomplete" ||
    (!filterVariant && !isSelectFilter && !isMultiSelectFilter && !isRangeFilter && !isDateFilter);

  return {
    isRangeFilter,
    isTextboxFilter,
    isSelectFilter,
    isMultiSelectFilter,
    isDateFilter,
    isAutocompleteFilter,
  };
}

export function FilterModeMenu({
  modes,
  currentMode,
  onSelect,
}: FilterModeMenuProps) {
  const current = modes.find((m) => m.value === currentMode) ?? modes[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label="切换筛选模式"
          className={cn(
            "inline-flex items-center justify-center rounded-md p-1 text-xs font-medium",
            "hover:bg-accent hover:text-accent-foreground",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "h-6 w-6",
          )}
          title={current.label}
        >
          {current.symbol}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {modes.map((mode, i) => (
          <React.Fragment key={mode.value}>
            {mode.divider && i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => onSelect(mode.value)}>
              <span className="w-5 text-center text-xs text-muted-foreground">
                {mode.symbol}
              </span>
              <span className="flex-1">{mode.label}</span>
              {mode.value === currentMode && (
                <Check className="h-3.5 w-3.5 text-primary" />
              )}
            </DropdownMenuItem>
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
