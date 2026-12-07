// ── EVTX 事件级别常量（唯一事实源）──
// Windows 事件级别：0=LogAlways 1=Critical 2=Error 3=Warning 4=Informational 5=Verbose。
// 注意「信息」是 4 不是 0（历史上侧栏曾把信息写成 0，导致 level IN (0) 恒为空）。
// 表格 / 筛选 / 详情面板一律从这里取名称、颜色、图标，杜绝三处漂移。

export const EVTX_LEVELS = {
  CRITICAL: 1,
  ERROR: 2,
  WARNING: 3,
  INFORMATION: 4,
  VERBOSE: 5,
} as const;

export const LEVEL_NAME: Record<number, string> = {
  1: "关键",
  2: "错误",
  3: "警告",
  4: "信息",
  5: "详细",
};

export const LEVEL_COLOR: Record<number, string> = {
  1: "#d93025",
  2: "#ea4335",
  3: "#f9ab00",
  4: "#4285f4",
  5: "#9aa0a6",
};

export const LEVEL_ICON: Record<number, string> = {
  1: "‼",
  2: "✕",
  3: "⚠",
  4: "i",
  5: "·",
};

/** 级别名；未知值（含 0=LogAlways）显示为「信息」。 */
export function levelName(level?: number | null): string {
  if (level == null) return "信息";
  return LEVEL_NAME[level] ?? "信息";
}

/** 级别色；未知值用信息蓝。 */
export function levelColor(level?: number | null): string {
  if (level == null) return LEVEL_COLOR[4];
  return LEVEL_COLOR[level] ?? LEVEL_COLOR[4];
}

/** 级别图标字符。 */
export function levelIcon(level?: number | null): string {
  if (level == null) return LEVEL_ICON[4];
  return LEVEL_ICON[level] ?? LEVEL_ICON[4];
}
