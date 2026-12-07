import { useCallback, useState } from "react";
import { Loader2 } from "lucide-react";

import { useAsyncData } from "~/hooks/use-async-data";
import type { EventStats, ScenarioData, ScenarioRebuildReport, ScenarioTableInfo, StatEntry } from "~/pipelines/evtx-analysis";
import {
  getEventStats,
  getScenarioData,
  getScenarioTables,
} from "~/pipelines/evtx-analysis";
import { RulePickerDialog } from "~/components/RulePickerDialog";

// ── Stats view: consumes the 7 stat_* tables + scenario tables the parse
// pipeline writes (migration plan Phase 4 / T4.1 + T4.2). ──
// 规则热重算：场景命中区可「更改规则」——在现有分析库上重跑规则路由
// （operator_reapply_rules），不重新解析 EVTX；重算后刷新场景表。

export function StatsPanel({
  sessionId,
  currentRules = [],
  channels = [],
}: {
  sessionId: string;
  currentRules?: string[];
  channels?: string[];
}) {
  const [version, setVersion] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [rebuildReport, setRebuildReport] = useState<ScenarioRebuildReport | null>(null);

  const { data, error, loading } = useAsyncData<
    [EventStats, ScenarioTableInfo[]]
  >(
    () => Promise.all([getEventStats(sessionId), getScenarioTables(sessionId)]),
    [sessionId, version],
    "加载统计数据失败",
  );

  const handleApplied = useCallback((report: ScenarioRebuildReport) => {
    setRebuildReport(report);
    setVersion((v) => v + 1);
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center flex-1 text-sm text-muted-foreground gap-2">
        <Loader2 className="size-4 animate-spin" />
        加载统计...
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex items-center justify-center flex-1">
        <div className="max-w-lg p-6 rounded-xl bg-destructive/10 ring-1 ring-destructive/20">
          <p className="text-sm font-medium text-destructive mb-1">统计加载失败</p>
          <p className="text-xs text-destructive/80">{error}</p>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const [stats, scenarioTables] = data;
  if (!stats.has_stats) {
    return (
      <div className="flex items-center justify-center flex-1">
        <div className="max-w-md text-center text-sm text-muted-foreground p-6">
          当前分析库没有统计数据（旧版分析产物）。点右上角「重新分析」用新管线重新解析即可生成。
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard title="级别分布" entries={stats.severity} colorFor={severityColor} />
        <StatCard title="Top EventID" entries={stats.event_id.map(eidEntry)} />
        <StatCard title="Top Provider" entries={stats.source} />
        <StatCard title="通道 / 机器" entries={mergeTop(stats.channel, stats.computer, 10)} />
      </div>

      <HourlyStrip entries={stats.hourly} />

      {rebuildReport && (
        <div
          data-testid="rebuild-report"
          className="rounded-md border border-green-500/30 bg-green-500/10 px-3 py-1.5 text-xs text-green-700"
        >
          ✓ 已应用 {rebuildReport.rules_used.length} 条规则：重建 {rebuildReport.tables.length}{" "}
          张场景表，命中 {rebuildReport.matched_events.toLocaleString()} /{" "}
          {rebuildReport.scanned_events.toLocaleString()} 事件
        </div>
      )}

      <ScenarioSection
        sessionId={sessionId}
        tables={scenarioTables}
        onOpenRules={() => setPickerOpen(true)}
      />

      <RulePickerDialog
        open={pickerOpen}
        sessionId={sessionId}
        currentRules={currentRules}
        channels={channels}
        onApplied={handleApplied}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
}

// ── helpers ──

function eidEntry(e: { event_id: number; provider_name: string | null; count: number }): StatEntry {
  return { name: String(e.event_id), count: e.count };
}

function mergeTop(a: StatEntry[], b: StatEntry[], n: number): StatEntry[] {
  return [...a.slice(0, n / 2), ...b.slice(0, n / 2)];
}

function severityColor(name: string): string {
  switch (name) {
    case "关键": return "#d93025";
    case "错误": return "#ea4335";
    case "警告": return "#f9ab00";
    case "详细": return "#9aa0a6";
    default: return "#4285f4";
  }
}

function StatCard({
  title,
  entries,
  colorFor,
}: {
  title: string;
  entries: StatEntry[];
  colorFor?: (name: string) => string;
}) {
  const max = Math.max(1, ...entries.map((e) => e.count));
  return (
    <div className="rounded-lg border bg-card p-3 min-w-0">
      <p className="text-xs font-medium text-muted-foreground mb-2">{title}</p>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground/60">无数据</p>
      ) : (
        <ul className="space-y-1.5">
          {entries.slice(0, 10).map((e, i) => (
            <li key={`${e.name}-${i}`} className="min-w-0">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium" title={e.name}>{e.name || "(空)"}</span>
                <span className="text-muted-foreground shrink-0">{e.count.toLocaleString()}</span>
              </div>
              <div className="h-1.5 mt-0.5 rounded-sm bg-secondary overflow-hidden">
                <div
                  className="h-full rounded-sm"
                  style={{
                    width: `${(e.count / max) * 100}%`,
                    backgroundColor: colorFor ? colorFor(e.name) : "#3b82f6",
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HourlyStrip({ entries }: { entries: { hour_bucket: string; count: number }[] }) {
  const max = Math.max(1, ...entries.map((e) => e.count));
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs font-medium text-muted-foreground mb-2">
        每小时事件量{entries.length > 0 && `（${entries[0].hour_bucket} 起）`}
      </p>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground/60">无数据</p>
      ) : (
        <div className="flex items-end gap-px h-16 min-w-0 overflow-hidden">
          {entries.map((e) => (
            <div
              key={e.hour_bucket}
              title={`${e.hour_bucket}: ${e.count}`}
              className="flex-1 min-w-[2px] bg-blue-500/70 rounded-t-sm"
              style={{ height: `${Math.max(4, (e.count / max) * 100)}%` }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ScenarioSection({
  sessionId,
  tables,
  onOpenRules,
}: {
  sessionId: string;
  tables: ScenarioTableInfo[];
  onOpenRules: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [rows, setRows] = useState<ScenarioData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openTable = useCallback(
    async (name: string) => {
      if (selected === name) {
        setSelected(null);
        setRows(null);
        return;
      }
      setSelected(name);
      setLoading(true);
      setError(null);
      try {
        setRows(await getScenarioData(sessionId, name));
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
        setRows(null);
      } finally {
        setLoading(false);
      }
    },
    [sessionId, selected],
  );

  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          场景命中（规则路由表）
        </p>
        <button
          type="button"
          onClick={onOpenRules}
          className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          ⚙ 更改规则
        </button>
      </div>
      {tables.length === 0 ? (
        <p className="text-xs text-muted-foreground/60">
          无场景表——解析时选择规则（profile / YAML）后，命中事件会写入对应场景表。
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {tables.map((t) => (
            <button
              key={t.name}
              type="button"
              onClick={() => openTable(t.name)}
              className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                selected === t.name
                  ? "bg-blue-50 border-blue-500 text-blue-700"
                  : "border-gray-200 text-gray-600 hover:bg-gray-50"
              }`}
            >
              {t.name} · {t.row_count.toLocaleString()}
            </button>
          ))}
        </div>
      )}

      {loading && (
        <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
          <Loader2 className="size-3 animate-spin" /> 加载场景数据...
        </p>
      )}
      {error && <p className="text-xs text-destructive mt-2">{error}</p>}
      {rows && (
        <div className="mt-2 overflow-auto max-h-72 border rounded">
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 bg-muted">
              <tr>
                {rows.columns.map((c) => (
                  <th key={c} className="text-left px-2 py-1 font-medium whitespace-nowrap">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.rows.map((row, ri) => (
                <tr key={ri} className="border-t border-gray-100">
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="px-2 py-1 align-top max-w-80 truncate"
                      title={cell}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
