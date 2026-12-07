import { invoke } from "@tauri-apps/api/core";
import type { EventsQuery } from "~/lib/generated/EventsQuery";
import type { EventsResult } from "~/lib/generated/EventsResult";
import type { EventDetail } from "~/lib/generated/EventDetail";
import type { RuleInfo } from "~/lib/generated/RuleInfo";
import type { AnalysisMeta } from "~/lib/generated/AnalysisMeta";
import type { EventStats } from "~/lib/generated/EventStats";
import type { ScenarioTableInfo } from "~/lib/generated/ScenarioTableInfo";
import type { ScenarioData } from "~/lib/generated/ScenarioData";
import type { ScenarioRebuildReport } from "~/lib/generated/ScenarioRebuildReport";
import type { FilterOptions } from "~/lib/generated/FilterOptions";

// Re-export generated types for consumers
export type { EventsQuery } from "~/lib/generated/EventsQuery";
export type { EventsFilters } from "~/lib/generated/EventsFilters";
export type { EventSummary } from "~/lib/generated/EventSummary";
export type { EventsResult } from "~/lib/generated/EventsResult";
export type { EventDetail } from "~/lib/generated/EventDetail";
export type { FilterOption } from "~/lib/generated/FilterOption";
export type { FilterOptions } from "~/lib/generated/FilterOptions";
export type { RuleInfo } from "~/lib/generated/RuleInfo";
export type { ParseProgress } from "~/lib/generated/ParseProgress";
export type { AnalysisMeta } from "~/lib/generated/AnalysisMeta";
export type { EventStats } from "~/lib/generated/EventStats";
export type { StatEntry } from "~/lib/generated/StatEntry";
export type { EventIdStat } from "~/lib/generated/EventIdStat";
export type { HourlyStat } from "~/lib/generated/HourlyStat";
export type { ScenarioTableInfo } from "~/lib/generated/ScenarioTableInfo";
export type { ScenarioData } from "~/lib/generated/ScenarioData";
export type { ScenarioRebuildReport } from "~/lib/generated/ScenarioRebuildReport";
export type { EventDataFieldFilter } from "~/lib/generated/EventDataFieldFilter";

/** 扫描 EVTX 通道。limit 限制扫描条数(选择器预勾选场景传 ~1000 即可,
 *  通道高度重复;不传=全量,大文件可能耗时数分钟)。 */
export function scanEvtxChannels(path: string, limit?: number): Promise<string[]> {
  return invoke<string[]>("scan_evtx_channels", { path, limit: limit ?? null });
}

export function listRules(rulesDir: string): Promise<RuleInfo[]> {
  return invoke<RuleInfo[]>("list_rules", { rulesDir });
}

// ── Operator system (session-based) ──

interface OperatorLoadResult {
  db_path: string;
  total_records: number;
  render: string;
  session_id: string;
  normalized_db_path?: string | null;
}

/**
 * Load a .evtx via the operator system: discovers a previous analysis.
 * Errors when no analysis exists (caller should enter selector mode).
 * Session is idempotent: same file → same session_id.
 */
export async function loadEvtxOperator(
  reportRoot: string,
  path: string,
): Promise<{ sessionId: string; meta: AnalysisMeta }> {
  const result = await invoke<OperatorLoadResult>("operator_load_file", {
    path,
    reportRoot,
    module: "evtx-analysis",
  });

  const meta = await invoke<AnalysisMeta>("operator_meta", {
    sessionId: result.session_id,
  });

  return { sessionId: result.session_id, meta };
}

export function parseEvtxFile(
  evtxPath: string,
  rulesPaths: string[],
  msgDbPath: string,
  outputDir: string,
  sourcePath: string,
  withXml = false,
): Promise<string> {
  return invoke<string>("parse_evtx_file", {
    evtxPath, rulesPaths, msgDbPath, outputDir, sourcePath, withXml,
  });
}

/** Event list query params (db_path is resolved from the session server-side). */
export type EventsQueryParams = Omit<EventsQuery, "db_path">;

/** Query paginated events with optional filters/sorting (session-routed). */
export function queryEvents(
  sessionId: string,
  query: EventsQueryParams,
): Promise<EventsResult> {
  return invoke<EventsResult>("operator_query_events", {
    sessionId,
    offset: query.offset,
    limit: query.limit,
    sortField: query.sort_field ?? null,
    sortOrder: query.sort_order ?? null,
    filters: query.filters ?? null,
  });
}

/** Fetch full detail for a single event by record ID (session-routed). */
export function getEventDetail(sessionId: string, eventRecordId: number): Promise<EventDetail> {
  return invoke<EventDetail>("operator_event_detail", { sessionId, eventRecordId });
}

/** 筛选对话框下拉取值（session-routed）。前端每会话缓存一次，重分析后失效重取。 */
export function getFilterOptions(sessionId: string): Promise<FilterOptions> {
  return invoke<FilterOptions>("operator_filter_options", { sessionId });
}

/** Aggregated statistics (stat_* tables written by the parse pipeline). */
export function getEventStats(sessionId: string): Promise<EventStats> {
  return invoke<EventStats>("operator_event_stats", { sessionId });
}

/** List scenario tables (rule-routed hits, e.g. security_events). */
export function getScenarioTables(sessionId: string): Promise<ScenarioTableInfo[]> {
  return invoke<ScenarioTableInfo[]>("operator_scenario_tables", { sessionId });
}

/** 规则热重算：在现有分析库上重跑规则路由并重建场景表（不重新解析 EVTX）。 */
export function reapplyRules(sessionId: string, rulesPaths: string[]): Promise<ScenarioRebuildReport> {
  return invoke<ScenarioRebuildReport>("operator_reapply_rules", { sessionId, rulesPaths });
}

/** Fetch rows of one scenario table (dynamic columns). */
export function getScenarioData(
  sessionId: string,
  table: string,
  limit = 200,
): Promise<ScenarioData> {
  return invoke<ScenarioData>("operator_scenario_data", { sessionId, table, limit });
}
