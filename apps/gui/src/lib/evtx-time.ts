// ── EVTX 筛选时间范围工具 ──
// 自 FilterSidebar 迁入（Phase 3）。上游管线 event_time 存储为本地时间
// "YYYY-MM-DD HH:MM:SS.ffffff"（空格分隔、无时区后缀）。过滤值必须同构——
// 否则 SQL 字符串比较在第 11 位 ' '(0x20) vs 'T'(0x54) 处错位
// （docs/evtx-tools-migration-plan.md T3.2）。

export type TimePreset = "all" | "today" | "24h" | "7d" | "custom";

export const TIME_PRESET_LABELS: Record<TimePreset, string> = {
  all: "任何时间",
  today: "今天",
  "24h": "过去 24 小时",
  "7d": "过去 7 天",
  custom: "自定义",
};

/** 本地时间 → SQLite event_time 同构串 "YYYY-MM-DD HH:MM:SS"。 */
export function formatLocalSqlite(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/** 预设 → 起止时间（custom 返回空对象，由调用方提供 datetime-local 值）。 */
export function getTimeRange(preset: TimePreset, now = new Date()): { start?: string; end?: string } {
  switch (preset) {
    case "today": {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return { start: formatLocalSqlite(start), end: formatLocalSqlite(now) };
    }
    case "24h": {
      const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      return { start: formatLocalSqlite(start), end: formatLocalSqlite(now) };
    }
    case "7d": {
      const start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      return { start: formatLocalSqlite(start), end: formatLocalSqlite(now) };
    }
    default:
      return {};
  }
}

/** datetime-local 值（"YYYY-MM-DDTHH:mm"）→ SQLite 同构串；空值原样返回。 */
export function datetimeLocalToSqlite(v: string): string {
  if (!v) return "";
  // datetime-local 秒可省；补 ":00" 对齐秒精度
  const [date, time = "00:00"] = v.split("T");
  return `${date} ${time.length === 5 ? time + ":00" : time}`;
}

/** SQLite 串 → datetime-local 值（截到分钟，供对话框回填）。 */
export function sqliteToDatetimeLocal(v: string | undefined): string {
  if (!v) return "";
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(v);
  return m ? `${m[1]}T${m[2]}` : "";
}

/** 由已应用的 time_start/end 反推预设（chips 文案与对话框回填共用）；不匹配 → custom。 */
export function detectTimePreset(start?: string, end?: string): TimePreset {
  if (!start && !end) return "all";
  const now = new Date();
  for (const preset of ["today", "24h", "7d"] as TimePreset[]) {
    const { start: s, end: e } = getTimeRange(preset, now);
    // 预设 end 随 now 漂移，只精确比较 start，end 比较到分钟
    if (s && e && start === s && (end ?? "").slice(0, 16) === e.slice(0, 16)) {
      return preset;
    }
  }
  return "custom";
}

/** chips 上的时间文案；自定义区间给紧凑摘要。 */
export function timeChipLabel(start?: string, end?: string): string {
  const preset = detectTimePreset(start, end);
  if (preset !== "custom") return TIME_PRESET_LABELS[preset];
  const a = (start ?? "…").slice(5, 16);
  const b = (end ?? "…").slice(5, 16);
  return `时间: ${a} ~ ${b}`;
}
