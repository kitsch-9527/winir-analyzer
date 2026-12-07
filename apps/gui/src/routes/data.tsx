import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAsyncData } from "~/hooks/use-async-data";
import { useSearchParams, useNavigate } from "react-router-dom";
import { ChevronDown, PanelLeft, RotateCcw } from "lucide-react";

import type { ReportSource } from "~/lib/report";
import { loadManifest } from "~/pipelines/report";
import type { PanelImperativeHandle } from "~/components/ui/resizable";
import { resolveRenderer, isRenderKnown, resolveCopyMember, memberRendererOptions } from "~/renderers/index";
import { CopyViewRenderer } from "~/renderers/copy-view/index";
import { buildTreeItems, type TreeNode } from "~/lib/tree-items";
import { FileTree } from "~/components/sidebar/file-tree";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from "~/components/ui/dropdown-menu";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "~/components/ui/resizable";

// ── Helpers ──

// manifest 取数走 pipelines/report.ts（C4：invoke 只在 pipelines/）

// ── Component ──

export default function DataPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const root = searchParams.get("root") ?? "";
  const tab = searchParams.get("tab") ?? "";
  const path = searchParams.get("path") ?? "";
  const file = searchParams.get("file") ?? "";
  const render = searchParams.get("render") ?? "";

  const [sourcesCollapsed, setSourcesCollapsed] = useState(false);

  const sourcesPanelRef = useRef<PanelImperativeHandle | null>(null);


  // Load manifest on mount or when root changes
  const manifestState = useAsyncData(
    () => (root ? loadManifest(root) : Promise.resolve(null)),
    [root],
    "Failed to load manifest",
  );
  const report = manifestState.data;
  const manifestError = manifestState.error;
  const manifestLoading = manifestState.loading;

  // Auto-select first source if none selected
  useEffect(() => {
    if (report && (!tab || !path)) {
      const first = report.sources[0];
      if (first) {
        setSearchParams(
          { root, tab: first.module, path: first.path },
          { replace: true },
        );
      }
    }
  }, [report, tab, path, root, setSearchParams]);

  const handleNodeSelect = useCallback(
    (node: TreeNode) => {
      if (node.type !== "leaf") return;
      if (node.memberFile) {
        setSearchParams({
          root,
          tab: node.module!,
          path: node.path!,
          file: node.memberFile,
        });
      } else {
        setSearchParams({ root, tab: node.module!, path: node.path! });
      }
    },
    [root, setSearchParams],
  );

  // 成员级「打开方式」切换（采集场景不可预测：声明格式打不开时人工换渲染器）
  const handleRenderChange = useCallback(
    (chosen: string) => {
      const next: Record<string, string> = { root, tab, path };
      if (file) next.file = file;
      if (chosen) next.render = chosen;
      setSearchParams(next);
    },
    [root, tab, path, file, setSearchParams],
  );

  const handleNewSession = useCallback(() => {
    navigate("/");
  }, [navigate]);

  const toggleSourcesPanel = useCallback(() => {
    const panel = sourcesPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, []);

  // Guard: no root in URL
  if (!root) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        No report loaded. Drop an archive on the import page to begin.
      </div>
    );
  }

  // Guard: loading
  if (manifestLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full" />
      </div>
    );
  }

  // Guard: error
  if (manifestError) {
    return (
      <div className="flex items-center justify-center h-full text-destructive">
        Error loading report: {manifestError}
      </div>
    );
  }

  if (!report) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground">
        No report data available.
      </div>
    );
  }

  // Look up the current source
  const source = report.sources.find(
    (s) => s.module === tab && s.path === path,
  );

  const treeItems = buildTreeItems(report.sources);

  return (
    <ResizablePanelGroup direction="horizontal">
      {/* Left: Sources panel */}
      <ResizablePanel
        panelRef={sourcesPanelRef}
        defaultSize="20%"
        minSize="5%"
        maxSize="40%"
        collapsible
        collapsedSize="0%"
        onResize={(size) => setSourcesCollapsed(size.asPercentage <= 0)}
      >
        <div className="flex flex-col h-full">
          {/* Report info */}
          <div className="flex items-center gap-2 shrink-0 border-b px-3 py-2.5">
            <span className="text-xs font-medium text-foreground truncate">{report.config_name}</span>
            <span className="text-xs text-muted-foreground shrink-0 ml-auto">{report.time}</span>
          </div>
          {/* Tree */}
          <div className="flex-1 overflow-hidden px-2 pt-2 pb-2">
            <FileTree
              items={treeItems}
              activePath={file ? `${path}|${file}` : path}
              onSelect={handleNodeSelect}
            />
          </div>
        </div>
      </ResizablePanel>

      <ResizableHandle withHandle />

      {/* Right: Main content */}
      <ResizablePanel defaultSize="80%" minSize="30%">
        <div className="flex flex-col h-full">
          {/* Header */}
          <header className="flex items-center gap-2 border-b px-4 py-1.5 min-h-0 shrink-0">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleSourcesPanel}
              aria-label={sourcesCollapsed ? "Show sources panel" : "Hide sources panel"}
            >
              <PanelLeft className="size-4" />
            </Button>
            {source && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground min-w-0 flex-1">
                <span className="font-medium text-foreground truncate">{source.label}</span>
                {source.summary && (
                  <>
                    <span className="text-border shrink-0">|</span>
                    <span className="truncate">{source.summary}</span>
                  </>
                )}
                <span className="text-border shrink-0">|</span>
                <span className="font-mono truncate">{source.path}</span>
                {source.render && !isRenderKnown(source.render) && (
                  <span
                    className="shrink-0 px-1.5 py-0.5 rounded bg-muted text-muted-foreground border font-mono"
                    title="无可用渲染器，仅显示源信息"
                  >
                    {source.render}
                  </span>
                )}
              </div>
            )}
            <Button variant="ghost" size="sm" onClick={handleNewSession}>
              <RotateCcw className="size-3.5" />
              <span className="ml-1">New Session</span>
            </Button>
          </header>

          {/* Content */}
          <div className="flex-1 flex flex-col overflow-hidden">
            {source ? (
              <SourceContent source={source} reportRoot={root} file={file} renderOverride={render || undefined} onRenderChange={handleRenderChange} />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground">
                Source not found:{" "}
                <code className="ml-1 font-mono text-sm bg-muted px-1 rounded">{tab} / {path}</code>
              </div>
            )}
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

// ── Source content (renderer or fallback) ──

interface SourceContentProps {
  source: ReportSource;
  reportRoot: string;
  /** copy 成员深链：打开该成员文件（而非清单）。 */
  file?: string;
  /** 成员「打开方式」人工覆盖（?render= 参数）。 */
  renderOverride?: string;
  /** 切换成员渲染器（写入 URL）。 */
  onRenderChange?: (render: string) => void;
}

/** 成员级「打开方式」工具栏：展示文件名 + 渲染器下拉（默认=声明/扩展名派生）。 */
function MemberViewToolbar({
  file,
  renderOverride,
  onRenderChange,
}: {
  file: string;
  renderOverride?: string;
  onRenderChange?: (render: string) => void;
}) {
  const options = useMemo(memberRendererOptions, []);
  const current = renderOverride ?? "";
  const currentLabel = options.find((o) => o.render === current)?.label ?? "默认";
  return (
    <div className="flex items-center gap-2 border-b px-3 py-1.5 shrink-0 min-h-0 text-xs text-muted-foreground">
      <span className="font-mono truncate flex-1" title={file}>{file}</span>
      <span className="shrink-0">打开方式</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-6 gap-1 px-2 text-xs">
            {currentLabel}
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuLabel>选择渲染器</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {options.map((o) => (
            <DropdownMenuItem key={o.render} onSelect={() => onRenderChange?.(o.render)}>
              {o.label}
              {o.render === current && <span className="ml-auto">✓</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {(!current || current === "sqlite-view") && (
        <span className="shrink-0 text-muted-foreground/70 hidden md:inline">
          文件可能不是所选格式（如火绒 VARDYHFS 专有 .db），打不开时请切换其他打开方式
        </span>
      )}
    </div>
  );
}

function SourceContent({ source, reportRoot, file, renderOverride, onRenderChange }: SourceContentProps) {
  // copy 源：有 file= 直接渲染该成员；否则渲染成员清单。
  if (source.render === "copy-view") {
    if (file) {
      const content = resolveCopyMember(source, reportRoot, file, renderOverride || undefined);
      return (
        <div className="flex flex-col h-full min-h-0">
          <MemberViewToolbar file={file} renderOverride={renderOverride} onRenderChange={onRenderChange} />
          <div className="flex-1 overflow-auto">
          {content ?? (
            <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
              未找到成员文件：{" "}
              <code className="ml-1 font-mono bg-muted px-1 rounded">{file}</code>
            </div>
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="flex-1 overflow-auto">
        <CopyViewRenderer source={source} reportRoot={reportRoot} />
      </div>
    );
  }

  // 空 render 由 resolveRenderer 内部按扩展名兜底（memberRender 派生），不算未知
  const renderKnown = !source.render || isRenderKnown(source.render);

  if (!renderKnown) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        Renderer not available for{" "}
        <code className="ml-1 font-mono bg-muted px-1 rounded">{source.render}</code>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      {resolveRenderer(source, reportRoot)}
    </div>
  );
}