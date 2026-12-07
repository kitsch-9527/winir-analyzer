import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReportSource } from "~/lib/report";
import { EvtxRuleSelector } from "~/components/evtx-rule-selector";
import { EvtxProgress } from "~/components/evtx-progress";
import type {
  AnalysisMeta,
  EventsFilters,
  EventDetail,
} from "~/pipelines/evtx-analysis";
import {
  parseEvtxFile,
  loadEvtxOperator,
  getEventDetail,
} from "~/pipelines/evtx-analysis";

import { EventToolbar, type EvtxView } from "./EventToolbar";
import { EventTable } from "./EventTable";
import { EventDetailPanel } from "./EventDetailPanel";
import { FilterDialog } from "./FilterDialog";
import { FilterChips } from "./FilterChips";
import { StatsPanel } from "./StatsPanel";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type PanelImperativeHandle,
} from "~/components/ui/resizable";
import { useDefaultLayout } from "react-resizable-panels";

// ── Types ──

export interface EvtxViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

type ViewMode = "loading" | "selector" | "running" | "grid";

/** 筛选对话框启用组数（全文搜索有独立入口，不计入） */
function countFilterGroups(f: EventsFilters): number {
  let n = 0;
  if (f.levels?.length) n++;
  if (f.time_start || f.time_end) n++;
  if (f.event_ids) n++;
  if (f.channel) n++;
  if (f.provider) n++;
  if (f.task_category) n++;
  if (f.keywords) n++;
  if (f.user_name) n++;
  if (f.computer) n++;
  return n;
}

/** LayoutStorage 能力探测：happy-dom 测试环境的 localStorage 是无方法空壳，
 *  隐私模式等场景也可能抛错——不满足 getItem/setItem 时回退内存实现
 *  （useDefaultLayout 对 storage 无空值保护，必须传入可用对象）。 */
function safeLayoutStorage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.getItem === "function" &&
      typeof localStorage.setItem === "function"
    ) {
      return localStorage;
    }
  } catch {
    /* ignore */
  }
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
  };
}

/** Derive the analysis directory path from the full EVTX path (parent/stem.evtx-analysis/). */
function analysisDirFromEvtx(fullEvtxPath: string): string {
  const parts = fullEvtxPath.split(/[/\\]/);
  const filename = parts.pop() ?? "";
  const stem = filename.replace(/\.evtx$/i, "");
  return parts.join("/") + "/" + stem + ".evtx-analysis";
}

// ── Component ──

export function EvtxViewRenderer({
  source,
  reportRoot,
}: EvtxViewRendererProps) {
  // Resolve full EVTX path
  const fullEvtxPath = reportRoot + "/" + source.path;

  // ── Mode state ──
  // All sources (.evtx and direct analysis .db) load through the operator
  // first; grid mode requires a session to route queries.
  const [mode, setMode] = useState<ViewMode>("loading");
  const [rulesPaths, setRulesPaths] = useState<string[]>([]);
  const [msgDbPath, setMsgDbPath] = useState<string>("");
  const [withXml, setWithXml] = useState(false);

  // After loading/parsing: operator session id (routes queries to analysis DB)
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [analysisMeta, setAnalysisMeta] = useState<AnalysisMeta | null>(null);

  // ── Event viewer state (grid mode) ──
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState<EventsFilters>({});
  const [view, setView] = useState<EvtxView>("table");
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [selectedEventDetail, setSelectedEventDetail] = useState<EventDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // ── 详情面板拖拽分栏（react-resizable-panels）──
  // 布局经 useDefaultLayout 持久化（localStorage, key = group id），收起态由
  // 面板 imperative handle 驱动；双击分隔条复位为默认 28%。
  const detailPanelRef = useRef<PanelImperativeHandle | null>(null);
  const [detailCollapsed, setDetailCollapsed] = useState(false);
  const { defaultLayout } = useDefaultLayout({
    id: "evtx-detail-split",
    storage: safeLayoutStorage(),
    onlySaveAfterUserInteractions: true,
    panelIds: ["evtx-table-panel", "evtx-detail-panel"],
  });

  const toggleDetailCollapse = useCallback(() => {
    const h = detailPanelRef.current;
    if (!h) return;
    if (h.isCollapsed()) {
      h.expand();
      setDetailCollapsed(false);
    } else {
      h.collapse();
      setDetailCollapsed(true);
    }
  }, []);

  const handleDetailReset = useCallback(() => {
    detailPanelRef.current?.resize(28);
    setDetailCollapsed(false);
  }, []);

  // 拖拽触发的收起（低于 minSize 自动折叠）也要同步按钮文案
  const syncDetailCollapsed = useCallback(() => {
    setDetailCollapsed(detailPanelRef.current?.isCollapsed() ?? false);
  }, []);

  // ── Derived paths ──
  const outputDir = useMemo(() => analysisDirFromEvtx(fullEvtxPath), [fullEvtxPath]);

  // ── On mount: load through the operator (analysis discovery / direct DB) ──
  useEffect(() => {
    if (mode !== "loading") return;
    let cancelled = false;

    loadEvtxOperator(reportRoot, source.path).then(({ sessionId: sid, meta }) => {
      if (cancelled) return;
      sessionIdRef.current = sid;
      setSessionId(sid);
      setAnalysisMeta(meta);
      setMode("grid");
    }).catch(() => {
      if (!cancelled) setMode("selector");
    });

    return () => { cancelled = true; };
  }, [mode, reportRoot, source.path]);

  // ── Load event detail when a row is selected ──
  useEffect(() => {
    if (mode !== "grid" || selectedEventId == null) return;
    const id = selectedEventId;
    let cancelled = false;

    async function load() {
      if (!sessionIdRef.current) return;
      setDetailLoading(true);
      try {
        const detail = await getEventDetail(sessionIdRef.current, id);
        if (!cancelled) {
          setSelectedEventDetail(detail);
          setDetailLoading(false);
        }
      } catch (err) {
        console.error("[evtx-view] getEventDetail failed:", err);
        if (!cancelled) {
          setSelectedEventDetail(null);
          setDetailLoading(false);
        }
      }
    }

    load();
    return () => { cancelled = true; };
  }, [mode, sessionId, selectedEventId]);

  // ── Handlers ──

  // 完成去重:done 事件路径与 invoke 返回兜底路径可能先后触发 handleParseDone
  const parseDoneRef = useRef(false);

  const handleStartAnalysis = useCallback(
    (selectedRules: string[], selectedMsgDbPath: string, withXmlFlag: boolean) => {
      parseDoneRef.current = false;
      setRulesPaths(selectedRules);
      setMsgDbPath(selectedMsgDbPath);
      setWithXml(withXmlFlag);
      setMode("running");
    },
    [],
  );

  const handleParseDone = useCallback(() => {
    if (parseDoneRef.current) return;
    parseDoneRef.current = true;
    // Analysis DB now exists — load it through the operator to get a session
    loadEvtxOperator(reportRoot, source.path).then(({ sessionId: sid, meta }) => {
      sessionIdRef.current = sid;
      setSessionId(sid);
      setAnalysisMeta(meta);
      setMode("grid");
    }).catch(() => {
      parseDoneRef.current = false; // 允许下次解析重走
      setMode("selector");
    });
  }, [reportRoot, source.path]);

  const handleReanalyze = useCallback(() => {
    parseDoneRef.current = false;
    sessionIdRef.current = null;
    setSessionId(null);
    setAnalysisMeta(null);
    // Reset event viewer state（筛选状态、chips、搜索一并重置——新会话新筛选）
    setSelectedEventId(null);
    setSelectedEventDetail(null);
    setTotal(0);
    setView("table");
    setFilters({});
    setSearchDraft("");
    setFilterOpen(false);
    setMode("selector");
  }, []);

  const reanalyzeEvtxPath = useMemo(() => {
    if (analysisMeta) {
      return reportRoot + "/" + analysisMeta.source_path;
    }
    return fullEvtxPath;
  }, [analysisMeta, reportRoot, fullEvtxPath]);

  const handleFiltersChange = useCallback((next: EventsFilters) => {
    setFilters(next);
    setSelectedEventId(null);
    setSelectedEventDetail(null);
  }, []);

  // ── 工具栏：全文搜索 / AND|OR / 筛选对话框 / 预设 ──

  const [filterOpen, setFilterOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const searchMode: "AND" | "OR" = (filters.search_mode as "AND" | "OR") ?? "OR";

  const commitSearch = useCallback(() => {
    setFilters((f) => ({ ...f, search_text: searchDraft.trim() || undefined }));
    setSelectedEventId(null);
    setSelectedEventDetail(null);
  }, [searchDraft]);

  const toggleSearchMode = useCallback(() => {
    setFilters((f) => ({
      ...f,
      search_mode: ((f.search_mode ?? "OR") === "OR" ? "AND" : "OR") as string,
    }));
  }, []);

  const applyPreset = useCallback((preset: EventsFilters) => {
    setFilters({ search_mode: "OR", ...preset });
    setSearchDraft(preset.search_text ?? "");
    setSelectedEventId(null);
    setSelectedEventDetail(null);
  }, []);

  const removeFilterChip = useCallback((patch: Partial<EventsFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setSelectedEventId(null);
    setSelectedEventDetail(null);
  }, []);

  const clearAllFilters = useCallback(() => {
    setFilters({});
    setSearchDraft("");
    setSelectedEventId(null);
    setSelectedEventDetail(null);
  }, []);

  const handleEventSelect = useCallback((eventId: number) => {
    setSelectedEventId(eventId);
  }, []);

  // ── Loading state (checking for existing analysis) ──
  if (mode === "loading") {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        检查已有分析...
      </div>
    );
  }

  // ── Selector mode ──
  if (mode === "selector") {
    return (
      <EvtxRuleSelector
        evtxPath={reanalyzeEvtxPath}
        onStartAnalysis={handleStartAnalysis}
      />
    );
  }

  // ── Running mode ──
  if (mode === "running") {
    return (
      <ParseRunner
        evtxPath={fullEvtxPath}
        rulesPaths={rulesPaths}
        msgDbPath={msgDbPath}
        outputDir={outputDir}
        sourcePath={source.path}
        withXml={withXml}
        onDone={handleParseDone}
      />
    );
  }

  // ── Grid mode ──
  const fileName = analysisMeta?.evtx_file ?? source.path.split(/[/\\]/).pop() ?? "";

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <EventToolbar
        fileName={fileName}
        totalEvents={analysisMeta?.total_events ?? total}
        filteredTotal={total}
        view={view}
        onViewChange={setView}
        onReanalyze={handleReanalyze}
        searchValue={searchDraft}
        onSearchChange={setSearchDraft}
        onSearchCommit={commitSearch}
        searchMode={searchMode}
        onSearchModeToggle={toggleSearchMode}
        activeFilterCount={countFilterGroups(filters)}
        onOpenFilter={() => setFilterOpen(true)}
        onApplyPreset={applyPreset}
        channels={analysisMeta?.channels ?? []}
      />

      {view === "stats" ? (
        <StatsPanel sessionId={sessionId ?? ""} currentRules={analysisMeta?.rules ?? []} channels={analysisMeta?.channels ?? []} />
      ) : (
        /* Main area: table + detail (vertical resizable split) + filter chips/dialog */
        <div className="flex flex-col flex-1 min-h-0">
          <FilterChips
            filters={filters}
            onRemove={removeFilterChip}
            onClearAll={clearAllFilters}
          />
          <ResizablePanelGroup
            direction="vertical"
            className="min-w-0 flex-1"
            defaultLayout={defaultLayout}
          >
            <ResizablePanel id="evtx-table-panel" defaultSize="72%" minSize="10%">
              <EventTable
                sessionId={sessionId ?? ""}
                filters={filters}
                onEventSelect={handleEventSelect}
                selectedEventId={selectedEventId}
                onTotalChange={setTotal}
              />
            </ResizablePanel>
            <ResizableHandle
              withHandle
              className="cursor-row-resize"
              title="拖拽调高 · 双击复位"
              onDoubleClick={handleDetailReset}
            />
            <ResizablePanel
              id="evtx-detail-panel"
              defaultSize="28%"
              minSize="12%"
              maxSize="70%"
              collapsible
              collapsedSize="36px"
              panelRef={detailPanelRef}
              onResize={syncDetailCollapsed}
            >
              <EventDetailPanel
                detail={selectedEventDetail}
                loading={detailLoading}
                collapsed={detailCollapsed}
                onToggleCollapse={toggleDetailCollapse}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
      )}

      {/* 筛选对话框（模态，仿 Windows「筛选当前日志」） */}
      <FilterDialog
        open={filterOpen}
        fileName={fileName}
        filters={filters}
        sessionId={sessionId ?? ""}
        onApply={handleFiltersChange}
        onClose={() => setFilterOpen(false)}
      />
    </div>
  );
}

// ── ParseRunner ──

function ParseRunner({
  evtxPath,
  rulesPaths,
  msgDbPath,
  outputDir,
  sourcePath,
  withXml,
  onDone,
}: {
  evtxPath: string;
  rulesPaths: string[];
  msgDbPath: string;
  outputDir: string;
  sourcePath: string;
  withXml: boolean;
  onDone: () => void;
}) {
  const startedRef = useRef(false);
  const [listenerReady, setListenerReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleListenerReady = useCallback(() => setListenerReady(true), []);

  useEffect(() => {
    // 握手:等 EvtxProgress 的 parse-progress 监听注册生效后再触发解析——
    // 否则 preparing 事件可能在监听生效前发出而被丢失,30s 守护随之失去依托。
    if (!listenerReady || startedRef.current) return;
    startedRef.current = true;

    parseEvtxFile(
      evtxPath,
      rulesPaths,
      msgDbPath,
      outputDir,
      sourcePath,
      withXml,
    ).then(
      () => {
        // 兜底完成路径:done 终态事件若丢失,命令成功返回本身就是完成信号
        // (去重由父级 parseDoneRef 负责)。
        onDone();
      },
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("ParseRunner: FAILED:", msg);
        setError(msg);
      },
    );
  }, [listenerReady, evtxPath, rulesPaths, msgDbPath, outputDir, sourcePath, withXml, onDone]);

  if (error) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="mx-auto max-w-lg w-full p-6 rounded-xl bg-destructive/10 ring-1 ring-destructive/20">
          <p className="text-sm font-medium text-destructive mb-2">解析失败</p>
          <pre className="text-xs text-destructive/80 whitespace-pre-wrap font-mono">{error}</pre>
        </div>
      </div>
    );
  }

  return <EvtxProgress outputDir={outputDir} onDone={onDone} onReady={handleListenerReady} />;
}
