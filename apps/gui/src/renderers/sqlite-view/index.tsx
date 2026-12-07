// ── SQLite 数据库渲染器（VirtualTable 基座）──
// 契约：只吃宿主传入的 `{ source, reportRoot }`（C8）。**不自带选文件按钮、不自带返回箭头、
// 不感知路由**——选源文件与壳归 routes/（工具区 ToolScaffold / 数据页 MemberViewToolbar）。
// 保留：SQL 面板 + 表选择器 + 详情面板 + 时间戳转换 + 解码/显示格式。

import { useState, useRef, useMemo, useCallback, useEffect } from "react";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "~/components/ui/resizable";
import { Button } from "~/components/ui/button";
import {
  Play,
  Terminal,
  Table as TableIcon,
  Clock,
} from "lucide-react";
import {
  loadSqliteDb,
  loadSqliteDbInfo,
  loadSqliteColumnStats,
  querySqliteTablePaginated,
  executeSqliteQuery,
  type SqliteSort,
  type SqliteFilter,
} from "~/pipelines/sqlite";
import { joinAbs } from "~/lib/path";
import type { ReportSource } from "~/lib/report";

import type { SqliteTableInfo } from "~/lib/generated/SqliteTableInfo";
import type { SqliteQueryResult } from "~/lib/generated/SqliteQueryResult";
import type { SqliteCell } from "~/lib/generated/SqliteCell";
import type { SqliteDbInfo } from "~/lib/generated/SqliteDbInfo";
import type { SqliteColumnStat } from "~/lib/generated/SqliteColumnStat";
import {
  VirtualTable,
  type PageLoader,
} from "~/components/VirtualTable";
import { JsonHighlight } from "~/components/JsonHighlight";
import { TruncatedWithTooltip } from "~/components/ui/truncated-with-tooltip";


// ── Module-level format conversion (pure functions, no component state) ──

export const DECODE_OPTS = [
  { value: "none", label: "无" },
  { value: "hex", label: "Hex" },
  { value: "base64", label: "Base64" },
  { value: "url", label: "URL" },
] as const;

export const DISPLAY_OPTS = [
  { value: "auto", label: "自动" },
  { value: "raw", label: "原始" },
  { value: "json", label: "JSON" },
  { value: "hex", label: "Hex" },
  { value: "timestamp", label: "时间戳" },
] as const;

export function applyDecode(raw: string, decode: string): string {
  if (!raw || decode === "none") return raw;
  switch (decode) {
    case "hex": {
      const cleaned = raw.replace(/\s+/g, "");
      try {
        const bytes: number[] = [];
        for (let i = 0; i < cleaned.length; i += 2)
          bytes.push(parseInt(cleaned.slice(i, i + 2), 16));
        return new TextDecoder().decode(new Uint8Array(bytes));
      } catch {
        return raw + "\n\n(Hex 解码失败)";
      }
    }
    case "base64": {
      try {
        return atob(raw);
      } catch {
        return raw + "\n\n(Base64 解码失败)";
      }
    }
    case "url": {
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw + "\n\n(URL 解码失败)";
      }
    }
    default:
      return raw;
  }
}

/** 时间戳值域判据，**与后端 hints 同一套**（设计稿 D5）：不用「十进制位数」，
 *  那会把任意 18 位数都当成 FILETIME。 */
const isUnixSeconds = (v: number) => v >= 1_500_000_000 && v < 2_000_000_000;
const isUnixMillis = (v: number) => v >= 1_500_000_000_000 && v < 2_000_000_000_000;
const isFiletime = (v: bigint) => v >= 130_000_000_000_000_000n && v < 140_000_000_000_000_000n;

/**
 * 时间戳换算。**一律本机时区，且必须带显式偏移后缀**（`2026-09-15 15:45:43 +08:00`）。
 *
 * 为什么后缀是必须的：同一份证据在 UTC+8 与 UTC-5 的机器上会显示成**同一天的不同时刻**，
 * 没有后缀时两张截图放在一起无法判断谁对。**不要顺手去掉后缀。**
 *
 * （2026-09-20 订正：此前这里写的是「一律 UTC」，并把本地时区称作「有意否决」。
 *  依据是本仓原约定就是本机——process-tree-view 用 toLocaleString、
 *  sqlite-view 改前用 getHours。原反对本机的理由只在「无时区标识」时才成立。）
 */
export function formatTimestamp(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const ms = parseTimestampMs(trimmed);
  if (ms === null) {
    // 旧实现把 1e5..1e9 也当秒，于是 netflow/startpos=27133398 被渲染成 1970-11-12
    // ——一个凭空捏造的「证据」。现在值域外一律不转换。
    return Number.isFinite(Number(trimmed))
      ? raw + "\n\n(不在已知时间戳值域)"
      : raw + "\n\n(不是数字，无法转换时间戳)";
  }
  return formatDateLocal(ms);
}

/** 解析成 Unix ms；不在任何已知值域时返回 null。三档判据与后端 hints 同一套（D5）。 */
function parseTimestampMs(trimmed: string): number | null {
  // Windows FILETIME（精度超过 2^53 → 必须用 BigInt）
  if (/^\d{16,}$/.test(trimmed)) {
    try {
      const ft = BigInt(trimmed);
      if (isFiletime(ft)) return Number(ft / 10000n - 11644473600000n);
    } catch {
      // 不是合法 BigInt → 继续按 Number 处理
    }
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  if (isUnixSeconds(num)) return num * 1000;
  if (isUnixMillis(num)) return num;
  return null;
}

function formatParts(d: Date, utc: boolean): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const y = utc ? d.getUTCFullYear() : d.getFullYear();
  const mo = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
  const da = utc ? d.getUTCDate() : d.getDate();
  const h = utc ? d.getUTCHours() : d.getHours();
  const mi = utc ? d.getUTCMinutes() : d.getMinutes();
  const s = utc ? d.getUTCSeconds() : d.getSeconds();
  return y + "-" + p(mo) + "-" + p(da) + " " + p(h) + ":" + p(mi) + ":" + p(s);
}

/** 本机偏移后缀（`+08:00` / `-05:00`）。注意 JS 的 getTimezoneOffset 符号与直觉相反。 */
export function localOffsetSuffix(ms: number): string {
  const offMin = -new Date(ms).getTimezoneOffset();
  const abs = Math.abs(offMin);
  const sign = offMin < 0 ? "-" : "+";
  return sign + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
}

/** 本机时区 + 显式偏移后缀。单元格与详情面板的**主**显示。 */
export function formatDateLocal(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "(无效的日期)";
  return formatParts(d, false) + " " + localOffsetSuffix(ms);
}

/** UTC。详情面板的**第二**行：跨工具对比用（火绒文档时间线 / EVTX / report.json 都按 UTC）。 */
export function formatDateUtc(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "(无效的日期)";
  return formatParts(d, true) + " UTC";
}

/** 详情面板用：本机 + UTC 两行；值域外/非数字给错误说明。 */
export function timestampLines(raw: string): { local: string; utc: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: "空值" };
  const ms = parseTimestampMs(trimmed);
  if (ms === null) {
    return {
      error: Number.isFinite(Number(trimmed))
        ? "不在已知时间戳值域（秒 1.5e9~2e9 / 毫秒 1.5e12~2e12 / FILETIME 1.3e17~1.4e17）"
        : "不是数字，无法转换时间戳",
    };
  }
  return { local: formatDateLocal(ms), utc: formatDateUtc(ms) };
}

/** 单元格里只取第一行——多行的错误提示留给详情面板。 */
export function formatTimestampCell(raw: string): string {
  return formatTimestamp(raw).split("\n")[0];
}

// ── 推测语义（hint）的呈现 ──

export function hintLabel(hint: string): string {
  switch (hint) {
    case "unix-seconds": return "Unix 秒（推测）";
    case "filetime": return "Windows FILETIME（推测）";
    case "bool": return "布尔开关（推测）";
    default: return hint + "（推测）";
  }
}

/** 推测语义的读法说明（详情面板徽标旁内联展示）。没有说明的返回 null。 */
export function hintNote(hint: string): string | null {
  switch (hint) {
    case "bool": return "0 = false（关）、1 = true（开）；仅凭取值 ≤ 1 猜测，计数/枚举取 0/1 时会误标";
    default: return null;
  }
}

/** 只有**时间类**推测才在单元格上打记号：`1789612681` 与 `3389` 在界面上长得一样，
 *  这才是需要逐格提醒的歧义；bool（0/1）没有竞争解释，不占位。 */
export function timeHintOf(hints: string[]): string | null {
  return hints.find((h) => h === "unix-seconds" || h === "filetime") ?? null;
}

export interface CellPresentation {
  text: string;
  marker: string | null;
  markerTitle: string | null;
}

/** `presentCell` 只读这两项——收窄入参，JSON 形态的夹具与部分数据可直接传入 */
export type PresentableCell = Pick<SqliteCell, "display" | "hints">;

export function presentCell(cell: PresentableCell): CellPresentation {
  const timeHint = timeHintOf(cell.hints);
  if (!timeHint) return { text: cell.display, marker: null, markerTitle: null };
  return {
    text: cell.display,
    marker: "⏱",
    markerTitle: hintLabel(timeHint) + "：" + formatTimestampCell(cell.display),
  };
}

/** VirtualTable 的 PageLoader 只传 Record<string,string>，单元格渲染器拿不到行索引，
 *  所以把该格的 SqliteCell 以**合成键**同行携带（合成键不是表格列，TanStack 不消费）。 */
export const CELL_META_PREFIX = "\u0000cell:";
export function cellMetaKey(column: string): string {
  return CELL_META_PREFIX + column;
}
export function parseCell(metaJson: string | undefined): SqliteCell | null {
  if (!metaJson) return null;
  try {
    return JSON.parse(metaJson) as SqliteCell;
  } catch {
    return null;
  }
}

export function applyDisplay(raw: string, display: string): string {
  if (!raw) return raw;
  switch (display) {
    case "raw":
      return raw;
    case "json": {
      try {
        return JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        return raw + "\n\n(不是有效的 JSON)";
      }
    }
    case "timestamp": {
      return formatTimestamp(raw);
    }
    case "hex": {
      const bytes = new TextEncoder().encode(raw);
      const lines: string[] = [];
      for (let i = 0; i < bytes.length; i += 16) {
        const slice = Array.from(bytes.slice(i, i + 16));
        const hex = slice.map((b) => b.toString(16).padStart(2, "0")).join(" ");
        const ascii = slice
          .map((b) => (b >= 32 && b <= 126 ? String.fromCodePoint(b) : "."))
          .join("");
        lines.push(
          `${i.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`,
        );
      }
      return lines.join("\n");
    }
    default:
      return raw;
  }
}

export function formatPipeline(raw: string, decode: string, display: string): string {
  const decoded = applyDecode(raw, decode);
  return applyDisplay(decoded, display);
}

// ── SQLite type → numeric helper ──

export function isNumericSqliteType(sqlType: string): boolean {
  const upper = sqlType.trim().toUpperCase();
  return /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL|BOOLEAN|BIT)/.test(upper);
}

// ── 搜索高亮 ──

export interface TextSegment {
  text: string;
  isMatch: boolean;
}

export function highlightText(text: string, search: string): TextSegment[] {
  if (!search || !text) return [{ text, isMatch: false }];

  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const result: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      result.push({ text: text.slice(lastIndex, match.index), isMatch: false });
    }
    result.push({ text: match[0], isMatch: true });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    result.push({ text: text.slice(lastIndex), isMatch: false });
  }

  return result.length > 0 ? result : [{ text, isMatch: false }];
}

export function HighlightText({
  text,
  search,
}: {
  text: string;
  search: string;
}) {
  if (!search) return <>{text}</>;

  const segments = highlightText(text, search);

  return (
    <>
      {segments.map((seg, i) =>
        seg.isMatch ? (
          <mark
            key={i}
            className="bg-yellow-200 dark:bg-yellow-800 text-foreground rounded-sm px-0.5"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

// ── 单元格与详情面板的呈现 ──

/** 表头的时间戳开关（设计稿 §10）。只出现在**数值列**；常显但弱化，开启后高亮。
 *  它与单元格里的 `⏱` 是**同一套状态的两个入口**。 */
function HeaderTimestampToggle({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const label = active ? "取消该列的时间戳显示" : "把该列按时间戳显示";
  return (
    <button
      type="button"
      className={
        "shrink-0 h-4 w-4 rounded flex items-center justify-center transition-colors " +
        (active
          ? "text-amber-600 dark:text-amber-400 bg-amber-500/15"
          : "text-muted-foreground/40 hover:text-foreground hover:bg-muted")
      }
      title={label + "（本机时区）"}
      aria-label={label}
      aria-pressed={active}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
    >
      <Clock className="h-3 w-3" />
    </button>
  );
}

/**
 * 单元格契约（设计稿 D6 / D9 / §10）：
 * - 关闭态：主文本 = `cell.display`；时间类推测打**可点**的 `⏱`（就地打开该列开关）
 * - 打开态：该列显示本机时间（带偏移后缀），`⏱` 消失——**显式断言取代了推测**
 * - 打开态但值域外：原值 + `?` 记号，**不允许静默无效果**
 */
function CellContent({
  value,
  forced,
  cell,
  onToggle,
}: {
  value: string;
  forced: boolean;
  cell: SqliteCell | null;
  onToggle: () => void;
}) {
  if (forced) {
    const lines = timestampLines(value);
    if ("error" in lines) {
      return (
        <span className="flex items-center gap-1 min-w-0 w-full">
          <TruncatedWithTooltip className="min-w-0 flex-1">{value}</TruncatedWithTooltip>
          <span
            className="shrink-0 text-[10px] leading-none text-muted-foreground cursor-help"
            title={lines.error}
            aria-label={lines.error}
          >
            ?
          </span>
        </span>
      );
    }
    return (
      <TruncatedWithTooltip className="min-w-0 flex-1" tooltipContent={lines.local + "  /  " + lines.utc}>
        {lines.local}
      </TruncatedWithTooltip>
    );
  }

  const presented = cell ? presentCell(cell) : { text: value, marker: null, markerTitle: null };

  return (
    <span className="flex items-center gap-1 min-w-0 w-full">
      <TruncatedWithTooltip className="min-w-0 flex-1">{presented.text}</TruncatedWithTooltip>
      {presented.marker ? (
        <button
          type="button"
          className="shrink-0 text-[10px] leading-none text-amber-600 dark:text-amber-400 hover:bg-amber-500/15 rounded px-0.5 cursor-pointer"
          title={(presented.markerTitle ?? "推测语义") + "；点击把该列按时间戳显示"}
          aria-label="推测是时间，点击把该列按时间戳显示"
          onClick={(e) => { e.stopPropagation(); onToggle(); }}
        >
          {presented.marker}
        </button>
      ) : null}
    </span>
  );
}

/** 详情面板元信息条：存储类别 / 值形态 / 字节数 / 推测语义 / 原始字节（ADR-0005 承重结构 #1）。 */
function CellMetaBar({ cell }: { cell: SqliteCell }) {
  return (
    <div className="mb-2 space-y-1 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>存储类别 <span className="font-mono text-foreground">{cell.storage}</span></span>
        <span className="text-border/60">|</span>
        <span>值形态 <span className="font-mono text-foreground">{cell.form}</span></span>
        {Number(cell.byte_len) > 0 && (
          <>
            <span className="text-border/60">|</span>
            <span>字节数 <span className="font-mono text-foreground">{String(cell.byte_len)}</span></span>
          </>
        )}
        {cell.hints.map((h) => (
          <span key={h}>
            <span className="text-amber-600 dark:text-amber-400" title={hintNote(h) ?? undefined}>{hintLabel(h)}</span>
            {hintNote(h) && <span className="ml-1">{hintNote(h)}</span>}
          </span>
        ))}
      </div>
      {cell.raw_hex != null && (
        <div>
          <span>原始字节 </span>
          <span className="font-mono break-all text-foreground/80">{cell.raw_hex || "(空)"}</span>
          {cell.raw_truncated && <span className="ml-1">（已截断，仅前 256 字节）</span>}
        </div>
      )}
    </div>
  );
}

// ── 详情面板内容组件 ──

function PreviewContent({
  raw,
  decodeFormat: decode,
  displayFormat: display,
  search = "",
}: {
  raw: string;
  decodeFormat: string;
  displayFormat: string;
  search?: string;
}) {
  const formatted = formatPipeline(raw, decode, display);

  // 时间戳：详情面板同时给**本机**与 **UTC** 两行（设计稿 §5.3 / §10）。
  // 本机满足阅读习惯；UTC 用于跨工具对比（火绒文档时间线 / EVTX / report.json 都按 UTC）。
  if (display === "timestamp") {
    const decoded = applyDecode(raw, decode);
    const lines = timestampLines(decoded);
    if ("error" in lines) {
      return (
        <div className="font-mono text-sm whitespace-pre-wrap break-words">
          <HighlightText text={decoded || "(空)"} search={search} />
          <div className="mt-1 text-xs text-muted-foreground">({lines.error})</div>
        </div>
      );
    }
    return (
      <div className="font-mono text-sm space-y-0.5">
        <div>
          <span className="mr-2 text-xs text-muted-foreground">本机</span>
          <HighlightText text={lines.local} search={search} />
        </div>
        <div>
          <span className="mr-2 text-xs text-muted-foreground">UTC</span>
          <HighlightText text={lines.utc} search={search} />
        </div>
      </div>
    );
  }

  // JSON 高亮：显示格式=JSON 且可解析时启用（叠加搜索高亮）
  if (display === "json") {
    try {
      const decoded = applyDecode(raw, decode);
      JSON.parse(decoded);
      return <JsonHighlight code={formatted} search={search} />;
    } catch {
      // Not valid JSON → fall through to plain text
    }
  }

  return (
    <div className="font-mono text-sm whitespace-pre-wrap break-words">
      <HighlightText text={formatted || "(空)"} search={search} />
    </div>
  );
}

// ── 页面内容 ──


// ── Component ──

const EMPTY_HEADERS: string[] = [];

/** 打开时间戳开关时的列宽。`2026-09-15 15:45:43 +08:00` 有 26 字符，130px 会截掉秒与偏移后缀；
 *  而偏移后缀正是本机时区方案的承重件（设计稿 §5.3 / §10）。 */
const TIMESTAMP_COL_WIDTH = 200;

export interface SqlitePageProps {
  /** 宿主给的数据源描述（含 manifest 相对 path） */
  source: ReportSource;
  /** 报告根目录（绝对） */
  reportRoot: string;
}

export function SqlitePageRenderer({ source, reportRoot }: SqlitePageProps) {
  // 库的绝对路径由标识符派生：渲染器不持有"当前打开哪个文件"的状态——那是宿主的。
  const dbPath = source.path ? joinAbs(reportRoot, source.path) : "";
  const [tables, setTables] = useState<SqliteTableInfo[] | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [queryResult, setQueryResult] = useState<SqliteQueryResult | null>(null);
  const [sqlInput, setSqlInput] = useState("SELECT * FROM table_name LIMIT 100");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showQueryPanel, setShowQueryPanel] = useState(false);
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  // 2026-09-18 收窄 VirtualTableApi 后：选中行由 `onRowClick(row, idx)` 直接给出，
  // 详情面板不再调用 `api.getRow()`；全局筛选通过 `onGlobalFilterChange` 观察。
  const [selectedRow, setSelectedRow] = useState<Record<string, string> | null>(null);
  const [tableGlobalFilter, setTableGlobalFilter] = useState("");
  const [selectedCol, setSelectedCol] = useState<string>("");
  const [decodeFormat, setDecodeFormat] = useState<string>("none");
  const [displayFormat, setDisplayFormat] = useState<string>("auto");
  const [timestampCols, setTimestampCols] = useState<Set<string>>(new Set());
  const [dbInfo, setDbInfo] = useState<SqliteDbInfo | null>(null);
  const [colStats, setColStats] = useState<SqliteColumnStat[] | null>(null);

  const toggleTimestamp = useCallback((colId: string) => {
    setTimestampCols((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId); else next.add(colId);
      return next;
    });
  }, []);

  const dbPathRef = useRef(dbPath);
  dbPathRef.current = dbPath;
  const selectedTableRef = useRef(selectedTable);
  selectedTableRef.current = selectedTable;

  const columns_ = queryResult?.columns ?? EMPTY_HEADERS;

  const columns = useMemo(() =>
    columns_.map((col) => ({
      id: col, accessorKey: col, header: col,
      size: timestampCols.has(col) ? TIMESTAMP_COL_WIDTH : 130,
      minSize: 60, maxSize: 600, enableSorting: true,
      meta: {
        headerExtras: ({ isNumeric }: { isNumeric: boolean }) =>
          isNumeric ? (
            <HeaderTimestampToggle active={timestampCols.has(col)} onToggle={() => toggleTimestamp(col)} />
          ) : null,
        cellRenderer: ({ value, row }: { value: string; row: Record<string, string> }) => (
          <CellContent
            value={value}
            forced={timestampCols.has(col)}
            cell={parseCell(row[cellMetaKey(col)])}
            onToggle={() => toggleTimestamp(col)}
          />
        ),
      },
    })),
  [columns_, timestampCols, toggleTimestamp]);

  const loadPage = useCallback<PageLoader>(async (offset, limit, sorts, filters, globalSearch) => {
    const db = dbPathRef.current;
    const table = selectedTableRef.current;
    if (!db || !table) return { rows: [], total: 0 };

    const sqliteSorts: SqliteSort[] = sorts.map((s) => ({ column: s.column, direction: s.direction }));
    const sqliteFilters: SqliteFilter[] = [];
    for (const f of filters) {
      if (typeof f.value === "string" && f.value)
        sqliteFilters.push({ column: f.column, operator: "contains", value: f.value });
      else if (Array.isArray(f.value))
        for (const v of f.value)
          if (typeof v === "string") sqliteFilters.push({ column: f.column, operator: "equals", value: v });
    }

    const result = await querySqliteTablePaginated(db, table, offset, limit, sqliteSorts, sqliteFilters, globalSearch || undefined);

    if (offset === 0)
      setQueryResult({ columns: result.columns, column_types: result.column_types, rows: [], total: result.total });

    const headers = result.columns;
    const rows = result.rows.map((row) => {
      const obj: Record<string, string> = {};
      headers.forEach((h, i) => {
        const cell = row[i];
        if (!cell) { obj[h] = ""; return; }
        // 原值原样放进去：转不转换交给 CellContent。
        // 列开关是纯 UI 状态，不该让 PageLoader 失效去重新取数。
        obj[h] = cell.display;
        // 合成键：把该格完整的 SqliteCell 同行带走，供单元格记号与详情面板使用。
        // 只对 BLOB / 有推测语义的格携带，避免给普通文本列白增内存。
        if (cell.storage === "blob" || cell.hints.length > 0) {
          // ts-rs 把 i64 映射成 bigint，而 JSON.stringify(bigint) 会抛 → 序列化时降级为 Number
          obj[cellMetaKey(h)] = JSON.stringify(cell, (_k, v) =>
            typeof v === "bigint" ? Number(v) : v,
          );
        }
      });
      return obj;
    });
    return { rows, total: Number(result.total) };
  }, []);


  const handleTableClick = useCallback((tableName: string, path?: string) => {
    const db = path ?? dbPath;
    if (!db) return;
    setSelectedTable(tableName); setSelectedCol("");
    setSqlInput("SELECT * FROM " + tableName + " LIMIT 100"); setError(null);
    // 列级存储类别直方图：按需（每表一次全表扫描），失败不阻塞表格。
    setColStats(null);
    loadSqliteColumnStats(db, tableName).then(setColStats).catch(() => setColStats(null));
  }, [dbPath]);

  // source 一变就整页重载：工具区换文件由脚手架换 key 重挂，数据页切成员换 source。
  useEffect(() => {
    if (!dbPath) return;
    setError(null); setSelectedTable(null); setQueryResult(null); setTables(null); setLoading(true);
    setDbInfo(null); setColStats(null);
    // 列时间戳开关按**列名**记：切表保留、切库清空（§10）——不同来源的库同名不同义。
    setTimestampCols(new Set());
    // 库级元数据是 O(1)，失败也不该拖垮整页——静默降级为不显示。
    loadSqliteDbInfo(dbPath).then(setDbInfo).catch(() => setDbInfo(null));
    loadSqliteDb(dbPath)
      .then((r) => { setTables(r); if (r.length > 0) handleTableClick(r[0].name, dbPath); })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
    // 豁免：本 effect **有意只按 dbPath 键控**（见上注释"source 一变就整页重载"）——
    // handleTableClick 是每渲染重建的组件内函数，并入依赖会让整页重载变成每渲染重跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbPath]);

  const handleExecute = async () => {
    if (!dbPath) return;
    setLoading(true); setError(null);
    try { const r = await executeSqliteQuery(dbPath, sqlInput.trim()); setQueryResult(r); setSelectedTable(null); }
    catch (err: unknown) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setLoading(false); }
  };

  const handleSqlKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleExecute(); }
  };

  const effectiveCol = selectedCol || (columns_.length > 0 ? columns_[0] : "");

  // 「自动」= 跟随该列开关（§10 / Q5-A）：列语义决定默认，手动选择仍可覆盖。
  const effectiveDisplay =
    displayFormat === "auto"
      ? (effectiveCol && timestampCols.has(effectiveCol) ? "timestamp" : "raw")
      : displayFormat;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="shrink-0 flex items-center gap-3 px-3 py-1.5 border-b bg-muted/20">
        <Button variant={showQueryPanel ? "default" : "outline"} size="sm" className="h-7 gap-1 text-xs shrink-0"
          onClick={() => setShowQueryPanel((p) => !p)}>
          <Terminal className="h-3.5 w-3.5" />查询
        </Button>
        <div className="flex items-center gap-2 text-xs text-muted-foreground shrink-0">
          {error ? <span className="text-destructive">{error}</span>
            : dbPath ? <span className="font-mono truncate max-w-[200px]" title={dbPath}>{dbPath}</span>
            : <span>未加载数据库</span>}
          {loading && <><span className="text-border/50">|</span>
            <span className="text-muted-foreground animate-pulse">加载中...</span></>}
        </div>
        {dbInfo && (
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground shrink-0">
            <span title="PRAGMA encoding">编码 {dbInfo.encoding}</span>
            <span className="text-border/60">|</span>
            <span title="page_size × page_count">页 {String(dbInfo.page_size)}×{String(dbInfo.page_count)}</span>
            <span className="text-border/60">|</span>
            <span title="PRAGMA journal_mode">journal {dbInfo.journal_mode}</span>
            {dbInfo.freelist_count > 0 && (
              <>
                <span className="text-border/60">|</span>
                <span
                  className="text-amber-600 dark:text-amber-400 font-medium"
                  title="空闲页 > 0：磁盘上可能有已删除记录的残留（取证线索）"
                >
                  空闲页 {String(dbInfo.freelist_count)}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {showQueryPanel && (
        <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-b bg-muted/10">
          <Terminal className="h-4 w-4 text-muted-foreground shrink-0" />
          <textarea className="flex-1 h-8 text-xs font-mono border rounded px-2 py-1 bg-background resize-none min-h-[28px]"
            placeholder="SELECT * FROM table_name LIMIT 100" value={sqlInput}
            onChange={(e) => setSqlInput(e.target.value)} onKeyDown={handleSqlKeyDown} />
          <Button variant="default" size="sm" className="h-8 gap-1 text-xs shrink-0"
            onClick={handleExecute} disabled={!dbPath || loading}>
            <Play className="h-3.5 w-3.5" />执行
          </Button>
        </div>
      )}

      <ResizablePanelGroup direction="horizontal" className="flex-1 min-h-0">
        <ResizablePanel defaultSize={20} minSize={10}>
          <div className="flex flex-col h-full border-r">
            <div className="shrink-0 px-2 py-1 text-xs font-medium text-muted-foreground border-b">表</div>
            <div className="flex-1 overflow-auto p-1">
              {!dbPath ? <p className="text-xs text-muted-foreground px-1 pt-1">未提供数据库路径</p>
                : tables === null ? <p className="text-xs text-muted-foreground px-1 pt-1">加载中...</p>
                : tables.length === 0 ? <p className="text-xs text-muted-foreground px-1 pt-1">无用户表</p>
                : <div className="space-y-0.5">{tables.map((t) => (
                  <button key={t.name}
                    className={"w-full flex items-center gap-1.5 px-2 py-1 text-xs rounded text-left transition-colors " +
                      (selectedTable === t.name ? "bg-accent text-accent-foreground font-medium" : "hover:bg-muted text-foreground")}
                    onClick={() => handleTableClick(t.name)}>
                    <TableIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="truncate flex-1">{t.name}</span>
                    <span className="tabular-nums text-muted-foreground shrink-0">{t.row_count.toLocaleString()}</span>
                  </button>
                ))}</div>}
            </div>
            {colStats && colStats.length > 0 && (
              <div className="shrink-0 border-t max-h-40 overflow-auto">
                <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  列存储类别<span className="ml-1 font-normal">（typeof，值级）</span>
                </div>
                <div className="px-2 pb-1 space-y-0.5">
                  {colStats.map((s) => (
                    <div key={s.column} className="flex items-baseline gap-1.5 text-[11px]">
                      <span className="truncate font-mono" title={s.column}>{s.column}</span>
                      <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                        {s.counts.map(([k, n]) => k + "×" + String(n)).join(" ")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={80} minSize={30}>
          <ResizablePanelGroup direction="vertical">
            <ResizablePanel defaultSize="70%" minSize="20%">
              <div className="h-full min-h-0">
                {selectedTable ? (
                  <VirtualTable
                    columns={columns}
                    loadPage={loadPage}
                    pageSize={500}
                    reloadDeps={[dbPath, selectedTable]}
                    onGlobalFilterChange={setTableGlobalFilter}
                    emptyText="无匹配数据"
                    loadingText="加载中..."
                    onRowClick={(row, idx) => {
                      setSelectedRow(row);
                      setSelectedRowIdx(idx);
                      if (!selectedCol && columns_.length > 0) setSelectedCol(columns_[0]);
                    }} />
                ) : <div className="flex items-center justify-center h-full text-muted-foreground">请选择一个表</div>}
              </div>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize="30%" minSize="10%">
              <div className="flex flex-col h-full min-h-0 border-t bg-background">
                <div className="shrink-0 px-2 py-1.5 border-b flex items-center gap-1.5 overflow-x-auto">
                  <span className="text-xs text-muted-foreground shrink-0">列</span>
                  <select className="flex-1 min-w-0 h-7 text-xs border rounded px-1.5 bg-background"
                    value={effectiveCol} onChange={(e) => setSelectedCol(e.target.value)}>
                    {columns_.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                  <span className="text-xs text-muted-foreground shrink-0">解码</span>
                  <select className="w-20 shrink-0 h-7 text-xs border rounded px-1.5 bg-background"
                    value={decodeFormat} onChange={(e) => setDecodeFormat(e.target.value)}>
                    {DECODE_OPTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                  </select>
                  <span className="text-xs text-muted-foreground shrink-0">显示</span>
                  <select className="w-20 shrink-0 h-7 text-xs border rounded px-1.5 bg-background"
                    value={displayFormat} onChange={(e) => setDisplayFormat(e.target.value)}>
                    {DISPLAY_OPTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                  </select>
                </div>
                <div className="flex-1 overflow-auto p-3">
                  {selectedRowIdx !== null ? (() => {
                    const row = selectedRow;
                    if (!row) return <div className="text-sm text-muted-foreground">加载中...</div>;
                    const cell = parseCell(row[cellMetaKey(effectiveCol)]);
                    return (
                      <>
                        {cell && <CellMetaBar cell={cell} />}
                        <PreviewContent
                          raw={cell ? cell.display : (row[effectiveCol] || "")}
                          decodeFormat={decodeFormat}
                          displayFormat={effectiveDisplay}
                          search={tableGlobalFilter}
                        />
                      </>
                    );
                  })() : <div className="text-sm text-muted-foreground">点击行以查看详情</div>}
                </div>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

export default SqlitePageRenderer;
