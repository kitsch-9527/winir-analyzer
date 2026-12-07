import { useEffect, useState, useCallback, useRef, useLayoutEffect, useMemo, createContext, useContext } from "react";
import { Search, ChevronUp, ChevronDown } from "lucide-react";
import { Tree, type NodeApi, type NodeRendererProps, type TreeApi } from "react-arborist";
import type { ReportSource } from "~/lib/report";
import type { RegNode } from "~/lib/generated/RegNode";
import type { RegValue } from "~/lib/generated/RegValue";
import { loadRegOperator, queryRegChildren, queryRegValues, searchReg, resolveRegPath } from "~/pipelines/reg";
import { RegValuePanel } from "./reg-value-panel";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { TruncatedWithTooltip } from "~/components/ui/truncated-with-tooltip";
import { TooltipProvider } from "~/components/ui/tooltip";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "~/components/ui/resizable";

export interface RegViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// ── Helpers ──

/**
 * Flatten a nested RegNode tree into a flat Map (full_path → RegNode).
 * Mutates `map` in place — caller owns the map.
 */
function flattenIntoMap(node: RegNode, map: Map<string, RegNode>) {
  map.set(node.full_path, node);
  for (const child of node.children) {
    flattenIntoMap(child, map);
  }
}

/**
 * Rebuild a nested RegNode[] tree from a flat Map.
 * Uses a parent→children index for O(n) reconstruction.
 */
function rebuildTree(map: Map<string, RegNode>): RegNode[] {
  // Build parent → child path index
  const parentIndex = new Map<string, string[]>();
  for (const path of map.keys()) {
    const lastSep = path.lastIndexOf("\\");
    const parentPath = lastSep === -1 ? "" : path.slice(0, lastSep);
    const siblings = parentIndex.get(parentPath) ?? [];
    siblings.push(path);
    parentIndex.set(parentPath, siblings);
  }

  // Recursively rebuild from path
  function rebuild(path: string): RegNode | null {
    const node = map.get(path);
    if (!node) return null;
    const childPaths = parentIndex.get(path) ?? [];
    // Use undefined children for lazy-load nodes (has_children=true but no children loaded yet).
    // React-arborist treats undefined children as "unloaded folder" and triggers onLoadChildren.
    const children: RegNode[] | undefined =
      node.has_children && childPaths.length === 0
        ? undefined
        : (childPaths.map(rebuild).filter(Boolean) as RegNode[]);
    return {
      name: node.name,
      full_path: node.full_path,
      has_children: node.has_children,
      children: children as RegNode[],
      values: node.values,
    };
  }

  const roots = parentIndex.get("") ?? [];
  return roots.map(rebuild).filter(Boolean) as RegNode[];
}

/**
 * Filter a tree to only keep nodes whose full_path is in the match set,
 * plus their ancestors (parent chain). Pure function — does not mutate inputs.
 */
export function filterTreeToMatches(nodes: RegNode[], matches: Set<string>): RegNode[] {
  const result: RegNode[] = [];
  for (const node of nodes) {
    const isMatch = matches.has(node.full_path);
    const filteredChildren = node.children ? filterTreeToMatches(node.children, matches) : [];
    if (isMatch || filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren });
    }
  }
  return result;
}

/** Search context passed to RegNodeRenderer for highlighting + width constraint */
interface SearchCtxValue {
  active: boolean;
  query: string;
  matches: Set<string> | null;
  selectedPath: string | null;
  /** Tree container width (px), used to constrain node-name max-width so
   *  TruncatedWithTooltip can detect overflow despite react-arborist's
   *  min-width:max-content on rows. 0 or negative = unset. */
  treeWidth: number;
}
const SearchCtx = createContext<SearchCtxValue>({ active: false, query: "", matches: null, selectedPath: null, treeWidth: 0 });

// ── Custom node renderer ──

/** Split text by query and highlight matching parts with <mark>. */
function HighlightedName({ name, query }: { name: string; query: string }) {
  if (!query) return <>{name}</>;

  const lower = name.toLowerCase();
  const q = query.toLowerCase();
  const parts: { text: string; match: boolean }[] = [];
  let idx = 0;

  while (idx < name.length) {
    const pos = lower.indexOf(q, idx);
    if (pos === -1) {
      parts.push({ text: name.slice(idx), match: false });
      break;
    }
    if (pos > idx) {
      parts.push({ text: name.slice(idx, pos), match: false });
    }
    parts.push({ text: name.slice(pos, pos + q.length), match: true });
    idx = pos + q.length;
  }

  return (
    <>
      {parts.map((part, i) =>
        part.match ? (
          <mark key={i} className="rounded-sm bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-700/60">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function RegNodeRenderer({
  node,
  style,
  dragHandle,
}: NodeRendererProps<RegNode>) {
  const search = useContext(SearchCtx);
  // Use both arbiter's internal selection AND our selectedPath for robustness
  // (tree data reconciliation after search filtering can lose arbiter state)
  const isSelected = node.isSelected || node.data.full_path === search.selectedPath;
  const isMatch = search.active && search.matches?.has(node.data.full_path);
  const ancestorOfMatch = search.active && !isMatch;

  // Constrain node name width so useOverflow detects truncation despite
  // react-arborist's min-width:max-content on rows.
  // treeWidth is the tree viewport width; subtract indent + icons + padding.
  const nodeNameMaxWidth = search.treeWidth > 0
    ? search.treeWidth - (parseFloat(String(style?.paddingLeft ?? "0"))) - 48
    : undefined;

  return (
    <div
      ref={dragHandle}
      style={style}
      className={`flex items-center gap-0 rounded-sm px-1 text-sm overflow-hidden ${
        isSelected
          ? "bg-accent text-accent-foreground font-medium"
          : isMatch
            ? "bg-amber-50 text-foreground hover:bg-amber-100 dark:bg-amber-950/30 dark:hover:bg-amber-950/50"
            : ancestorOfMatch
              ? "text-foreground/60 hover:bg-muted"
              : "text-foreground hover:bg-muted"
      }`}
    >
      <span className="inline-flex items-center gap-1 whitespace-nowrap min-w-0">
        {/* Expand/collapse arrow */}
        {node.data.has_children ? (
          <svg
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 ${
              node.isOpen ? "rotate-90" : ""
            }`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        ) : (
          <span className="inline-block w-4 shrink-0" />
        )}

        {/* Folder/file icon */}
        {node.data.has_children ? (
          node.isOpen ? (
            <svg
              className="h-4 w-4 shrink-0 text-muted-foreground"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
            </svg>
          ) : (
            <svg
              className="h-4 w-4 shrink-0 text-muted-foreground"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
              <path d="M2 10h20" />
            </svg>
          )
        ) : (
          <svg
            className="h-4 w-4 shrink-0 text-muted-foreground/50"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
            <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          </svg>
        )}

        {/* Node name with conditional tooltip and highlight */}
        {search.active && search.query ? (
          <HighlightedName name={node.data.name} query={search.query} />
        ) : (
          <TruncatedWithTooltip className="font-mono text-xs" maxWidth={nodeNameMaxWidth}>{node.data.name}</TruncatedWithTooltip>
        )}
      </span>
    </div>
  );
}


// ── Main component ──

export function RegViewRenderer({ source, reportRoot }: RegViewRendererProps) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedNode, setSelectedNode] = useState<RegNode | null>(null);
  const [selectedValues, setSelectedValues] = useState<RegValue[] | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<Set<string> | null>(null);
  const [searchActive, setSearchActive] = useState(false);
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);

  // Path bar state
  const [currentPath, setCurrentPath] = useState("");
  const [pathInput, setPathInput] = useState("");
  const pathInputRef = useRef("");
  const [pathError, setPathError] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);

  // Operator session (idempotent per file); ref avoids stale closures in callbacks
  const sessionIdRef = useRef<string | null>(null);

  // Flat node map: full_path → RegNode (single source of truth)
  const nodeMapRef = useRef<Map<string, RegNode>>(new Map());
  // Nested tree derived from nodeMap (fed to react-arborist)
  const [treeData, setTreeData] = useState<RegNode[]>([]);

  // Track which full_paths have had their values loaded
  const valuesLoadedRef = useRef<Set<string>>(new Set());
  // Cache loaded values so re-select restores immediately (not flash "Loading...")
  const valuesCacheRef = useRef<Map<string, RegValue[]>>(new Map());
  // Track previously selected path — re-click triggers toggle (expand/collapse)
  const prevSelectedPathRef = useRef<string | null>(null);

  // Tree container dimensions for virtual scrolling
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const [treeDims, setTreeDims] = useState({ width: 0, height: 0 });

  // Measure tree container synchronously after each layout
  const measureTree = useCallback(() => {
    const el = treeContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 1 && rect.height > 1) {
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setTreeDims(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    }
  }, []);

  // Measure tree after render + attach ResizeObserver once container exists
  const roRef = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const el = treeContainerRef.current;
    if (!el) return;

    // Synchronous measure after each render
    measureTree();

    // Attach ResizeObserver once (handles window/panel resize, drag handle)
    if (!roRef.current) {
      roRef.current = new ResizeObserver(() => measureTree());
      roRef.current.observe(el);
    }
  });
  // Cleanup ResizeObserver on unmount
  useEffect(() => {
    return () => {
      if (roRef.current) {
        roRef.current.disconnect();
        roRef.current = null;
      }
    };
  }, []);

  // Initial load
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedNode(null);
    setSelectedValues(null);
    valuesLoadedRef.current = new Set();
    valuesCacheRef.current = new Map();
    prevSelectedPathRef.current = null;

    loadRegOperator(reportRoot, source.path)
      .then(({ sessionId: sid, preview }) => {
        if (cancelled) return;
        sessionIdRef.current = sid;
        const map = new Map<string, RegNode>();
        flattenIntoMap(preview, map);
        nodeMapRef.current = map;
        setTreeData(rebuildTree(map));
        setCurrentPath(preview.full_path);
        setPathInput(preview.full_path);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load registry");
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [reportRoot, source.path]);

  // Shared helper: fetch children from backend and update tree data
  const loadChildrenForPath = useCallback(async (fullPath: string) => {
    if (!sessionIdRef.current) return;
    const children = await queryRegChildren(sessionIdRef.current, fullPath);
    const map = nodeMapRef.current;
    for (const child of children) {
      map.set(child.full_path, child);
    }
    setTreeData(rebuildTree(map));
  }, []);

  // Select handler: track selection + toggle on re-click of folders
  const handleSelect = useCallback((nodes: NodeApi<RegNode>[]) => {
    if (nodes.length === 0) return;
    const node = nodes[0];
    const isReclick = prevSelectedPathRef.current === node.data.full_path;
    prevSelectedPathRef.current = node.data.full_path;

    setSelectedNode(node.data);

    // Re-click of a folder: toggle expand/collapse
    // (Arborist toggles on first click but not on re-click of selected node)
    if (isReclick && node.data.has_children) {
      node.toggle();
    }
  }, []);

  // Reactively load values when selectedNode changes
  useEffect(() => {
    if (!selectedNode) {
      setSelectedValues(null);
      return;
    }

    let cancelled = false;
    const path = selectedNode.full_path;

    if (valuesCacheRef.current.has(path)) {
      setSelectedValues(valuesCacheRef.current.get(path)!);
      return;
    }

    setSelectedValues(null);
    if (!sessionIdRef.current) return;
    queryRegValues(sessionIdRef.current, path)
      .then((values) => {
        if (cancelled) return;
        valuesCacheRef.current.set(path, values);
        setSelectedValues(values);
      })
      .catch(() => {
        if (!cancelled) setSelectedValues([]);
      });

    // Trigger lazy-load for unloaded folders
    if (selectedNode.has_children && selectedNode.children == null) {
      loadChildrenForPath(path).catch(() => {});
    }

    return () => { cancelled = true; };
  }, [selectedNode, reportRoot, source.path, loadChildrenForPath]);


  // Tree API ref for programmatic selection/navigation
  const treeRef = useRef<TreeApi<RegNode> | null>(null);

  // Search match function for react-arborist client-side filtering
  const searchMatch = useCallback(
    (node: NodeApi<RegNode>, term: string) => {
      return node.data.name.toLowerCase().includes(term.toLowerCase());
    },
    [],
  );

  // Search handler: calls backend searchReg, filters tree, manages navigation state
  const handleSearch = useCallback(async () => {
    const query = searchQuery.trim();
    if (!query) {
      setSearchMatches(null);
      setSearchActive(false);
      setCurrentMatchIndex(0);
      setTreeData(rebuildTree(nodeMapRef.current));
      return;
    }

    if (!sessionIdRef.current) return;

    try {
      const matches = await searchReg(sessionIdRef.current, query);
      const matchSet = new Set(matches);

      // Load any match paths not yet in the tree (e.g., deep unloaded paths)
      const map = nodeMapRef.current;
      for (const matchPath of matches) {
        if (map.has(matchPath)) continue;
        const segments = matchPath.split("\\");
        let acc = "";
        for (let i = 0; i < segments.length; i++) {
          acc = i === 0 ? segments[i] : `${acc}\\${segments[i]}`;
          if (!map.has(acc)) {
            const parentPath = i === 0 ? "" : acc.substring(0, acc.lastIndexOf("\\"));
            try {
              if (!sessionIdRef.current) break;
              const children = await queryRegChildren(sessionIdRef.current, parentPath);
              for (const c of children) map.set(c.full_path, c);
            } catch {
              // loading failed — skip this segment
            }
          }
        }
      }

      setSearchMatches(matchSet);
      setSearchActive(true);
      setCurrentMatchIndex(0);

      const filtered = filterTreeToMatches(rebuildTree(map), matchSet);
      setTreeData(filtered);
    } catch {
      // search failed — keep current tree
    }
  }, [searchQuery]);

  // Ordered list of matching full_paths for navigation
  const orderedMatches = useMemo(() => {
    return searchMatches ? [...searchMatches].sort() : [];
  }, [searchMatches]);

  // Navigate to a match by index
  const navigateToMatch = useCallback((index: number) => {
    const path = orderedMatches[index];
    if (!path) return;
    treeRef.current?.select(path);
  }, [orderedMatches]);

  const goToNextMatch = useCallback(() => {
    if (orderedMatches.length === 0) return;
    const nextIdx = currentMatchIndex >= orderedMatches.length - 1 ? 0 : currentMatchIndex + 1;
    setCurrentMatchIndex(nextIdx);
    navigateToMatch(nextIdx);
  }, [orderedMatches, currentMatchIndex, navigateToMatch]);

  const goToPrevMatch = useCallback(() => {
    if (orderedMatches.length === 0) return;
    const prevIdx = currentMatchIndex <= 0 ? orderedMatches.length - 1 : currentMatchIndex - 1;
    setCurrentMatchIndex(prevIdx);
    navigateToMatch(prevIdx);
  }, [orderedMatches, currentMatchIndex, navigateToMatch]);

  // Auto-select first match once after search completes.
  // Intentionally NOT depending on selectedNode — that would override the user's manual selection.
  useEffect(() => {
    if (searchActive && orderedMatches.length > 0) {
      const timer = setTimeout(() => {
        treeRef.current?.select(orderedMatches[0]);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [searchActive, orderedMatches]);

  // Update path bar when tree node is selected (regardless of search mode)
  useEffect(() => {
    if (selectedNode) {
      setCurrentPath(selectedNode.full_path);
      setPathInput(selectedNode.full_path);
      setPathError(null);
    }
  }, [selectedNode]);

  // Deferred tree selection: after treeData is rebuilt, select + expand target node
  useEffect(() => {
    if (pendingSelection && treeData.length > 0) {
      const timer = setTimeout(() => {
        treeRef.current?.openParents(pendingSelection);
        treeRef.current?.select(pendingSelection);
        setPendingSelection(null);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [pendingSelection, treeData]);

  // Path navigation handler — reads ref for fresh value, avoids stale closure
  const handlePathNavigate = useCallback(async () => {
    const target = pathInputRef.current.trim();
    if (!target) return;
    setPathError(null);

    // If already in tree, just select
    if (nodeMapRef.current.has(target)) {
      setCurrentPath(target);
      setPendingSelection(target);
      return;
    }

    if (!sessionIdRef.current) return;

    try {
      // Backend validates path exists, returns the node with children
      const resolvedNode = await resolveRegPath(sessionIdRef.current, target);

      // Insert resolved node + its immediate children into map
      const map = nodeMapRef.current;
      map.set(resolvedNode.full_path, resolvedNode);
      for (const child of resolvedNode.children) {
        map.set(child.full_path, child);
      }

      // Load any missing ancestors via lazy-load
      const segments = target.split("\\");
      let accumulated = "";
      for (let i = 0; i < segments.length; i++) {
        accumulated = i === 0 ? segments[i] : `${accumulated}\\${segments[i]}`;
        if (!map.has(accumulated)) {
          const parentPath = i === 0 ? "" : accumulated.substring(0, accumulated.lastIndexOf("\\"));
          if (!sessionIdRef.current) break;
          const children = await queryRegChildren(sessionIdRef.current, parentPath);
          for (const c of children) map.set(c.full_path, c);
        }
      }

      setCurrentPath(target);
      setTreeData(rebuildTree(map));
      setPendingSelection(target);
    } catch (err) {
      setPathError(err instanceof Error ? err.message : String(err));
    }
    // 豁免：reportRoot / source.path **不被函数体直接引用是刻意的**（见下行原注释）——
    // 路径输入走 ref 防闭包陈旧；这两个依赖的作用是让回调身份随文件切换刷新，
    // 供下游 memo 化消费者比对。删掉它们属于行为变更而非清理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportRoot, source.path]); // ref used for pathInput — no stale closure

  // ── Render states ──

  if (loading) {
    return (
      <div className="flex h-full flex-col gap-2 p-3">
        <Card>
          <CardContent className="flex flex-col gap-3 p-4">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        <table className="border-separate border-spacing-x-4 border-spacing-y-1.5">
          <tbody>
            <tr>
              <td className="text-muted-foreground font-medium">Path</td>
              <td className="font-mono text-foreground">{source.path || "(无文件)"}</td>
            </tr>
            <tr>
              <td className="text-muted-foreground font-medium">Label</td>
              <td>{source.label}</td>
            </tr>
            {source.summary && (
              <tr>
                <td className="text-muted-foreground font-medium">Summary</td>
                <td>{source.summary}</td>
              </tr>
            )}
            <tr>
              <td className="text-muted-foreground font-medium">Render</td>
              <td className="font-mono">{source.render}</td>
            </tr>
            <tr>
              <td className="text-muted-foreground font-medium">Error</td>
              <td className="text-destructive">{error}</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }

  if (treeData.length === 0) {
    return (
      <div className="flex h-full flex-col gap-2 p-3">
        <Card>
          <CardContent className="flex items-center justify-center p-6 text-sm text-muted-foreground">
            No data
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      {/* Path bar */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground shrink-0">Path</span>
        <div className="relative flex-1">
          <div className="flex gap-1">
            <Input
              value={pathInput}
              onChange={(e) => { pathInputRef.current = e.target.value; setPathInput(e.target.value); setPathError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") handlePathNavigate(); }}
              placeholder={currentPath || "Registry path..."}
              className="flex-1 font-mono text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={handlePathNavigate}
              aria-label="Go to path"
              className="shrink-0 h-9 text-xs"
            >
              Go
            </Button>
          </div>
          {pathError && (
            <span className="text-xs text-destructive mt-0.5 block">
              {pathError}
            </span>
          )}
        </div>
      </div>

      {/* Search bar */}
      <div className="relative">
        <Input
          placeholder="Search keys or values..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pr-9"
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSearch();
          }}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute right-1 top-1/2 -translate-y-1/2"
          onClick={handleSearch}
          aria-label="Search"
        >
          <Search className="h-4 w-4" />
        </Button>
      </div>

      {/* Match counter + navigation */}
      {searchActive && searchMatches && (
        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span>找到 {searchMatches.size} 个匹配</span>
          {orderedMatches.length > 1 && (
            <span className="flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={goToPrevMatch}
                aria-label="上一个匹配"
                className="h-5 w-5"
              >
                <ChevronUp className="h-3 w-3" />
              </Button>
              <span className="tabular-nums">{currentMatchIndex + 1}/{orderedMatches.length}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={goToNextMatch}
                aria-label="下一个匹配"
                className="h-5 w-5"
              >
                <ChevronDown className="h-3 w-3" />
              </Button>
            </span>
          )}
        </div>
      )}

      {/* Tree + Value panel — resizable split */}
      <ResizablePanelGroup
        direction="horizontal"
        className="flex-1 min-h-0"
      >
        <ResizablePanel defaultSize="40%" minSize="15%">
          <TooltipProvider>
          <Card className="relative h-full min-h-0 p-0 overflow-hidden border border-border/50">
            <CardContent className="absolute inset-0 overflow-hidden p-0">
              <div
                ref={treeContainerRef}
                className="absolute inset-0 overflow-hidden"
                style={{ scrollbarGutter: "stable" }}
              >
                <SearchCtx.Provider value={{ active: searchActive, query: searchQuery, matches: searchMatches, selectedPath: selectedNode?.full_path ?? null, treeWidth: treeDims.width }}>
                <Tree
                  ref={treeRef}
                  data={treeData}
                  width={treeDims.width}
                  height={treeDims.height}
                  idAccessor={(node) => node.full_path}
                  onSelect={handleSelect}
                  searchTerm={searchActive ? undefined : (searchQuery || undefined)}
                  searchMatch={searchMatch}
                  rowHeight={28}
                  indent={16}
                  overscanCount={5}
                  disableDrag
                  disableDrop
                  disableEdit
                >
                  {RegNodeRenderer}
                </Tree>
                </SearchCtx.Provider>
              </div>
            </CardContent>
          </Card>
          </TooltipProvider>
        </ResizablePanel>

        <ResizableHandle withHandle />

        <ResizablePanel defaultSize="60%" minSize="15%">
          <Card className="relative h-full min-h-0 p-0 overflow-hidden border border-border/50">
            <CardContent className="absolute inset-0 overflow-auto p-0">
            {selectedValues !== null ? (
              selectedNode ? (
                <RegValuePanel node={{ ...selectedNode, values: selectedValues }} searchHighlight={searchActive ? searchQuery : undefined} />
              ) : null
            ) : selectedNode ? (
              <div className="flex items-center justify-center p-6 text-sm text-muted-foreground">
                Loading values...
              </div>
            ) : (
              <div className="flex items-center justify-center p-6 text-sm text-muted-foreground">
                Select a key to view its values
              </div>
            )}
          </CardContent>
          </Card>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
