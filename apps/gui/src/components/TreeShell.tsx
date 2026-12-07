// ── TreeShell: shared tree container with search, dimensions, and Arborist skeleton ──
// Encapsulates the common patterns across file-tree, reg-view, and file-tree-view:
// - Search input with filter
// - Container dimensions measurement
// - Tree wrapper with consistent props
// - Loading/error/empty states

import type React from "react";
import { useState, useRef, useCallback, type ReactNode } from "react";
import { Tree, type TreeApi, type NodeRendererProps } from "react-arborist";
import { Search, X } from "lucide-react";
import { useTreeDimensions } from "~/hooks/use-tree-dimensions";
import { Spinner } from "~/components/ui/primitives";

export interface TreeShellProps<T> {
  /** Tree data (already filtered if needed) */
  data: T[];
  /** Unique accessor for each node */
  idAccessor: (node: T) => string;
  /** Render each tree node（透传 react-arborist 的渲染 props） */
  children: (props: NodeRendererProps<T>) => ReactNode;
  /** Called when a node is activated (double-click or Enter) */
  onActivate?: (node: T) => void;
  /** Current selection path */
  selection?: string | null;
  /** Initial open state (path → open) */
  initialOpenState?: Record<string, boolean>;
  /** Search term for client-side filtering */
  searchTerm?: string;
  /** Search match function */
  searchMatch?: (node: T, term: string) => boolean;
  /** Row height in px. Default: 28 */
  rowHeight?: number;
  /** Indent in px. Default: 16 */
  indent?: number;
  /** Show search input. Default: true */
  showSearch?: boolean;
  /** Search input placeholder */
  searchPlaceholder?: string;
  /** Extra toolbar content (before search) */
  toolbarExtras?: ReactNode;
  /** Loading state */
  loading?: boolean;
  /** Error state */
  error?: string | null;
  /** Empty state text */
  emptyText?: string;
  /** Extra class names */
  className?: string;
  /** Callback to get TreeApi ref */
  treeRef?: React.Ref<TreeApi<T> | undefined>;
}

export function TreeShell<T>({
  data,
  idAccessor,
  children,
  onActivate,
  selection,
  initialOpenState,
  searchTerm: externalSearchTerm,
  searchMatch,
  rowHeight = 28,
  indent = 16,
  showSearch = true,
  searchPlaceholder = "搜索...",
  toolbarExtras,
  loading = false,
  error = null,
  emptyText,
  className = "",
  treeRef,
}: TreeShellProps<T>) {
  const [internalSearch, setInternalSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const { width, height } = useTreeDimensions(containerRef);

  // Controlled when the parent passes searchTerm; otherwise internal input drives it.
  const controlled = externalSearchTerm !== undefined;
  const searchTerm = controlled ? externalSearchTerm : internalSearch;
  const setSearchTerm = (v: string) => {
    if (!controlled) setInternalSearch(v);
  };

  const handleActivate = useCallback(
    (node: { data: T }) => {
      onActivate?.(node.data);
    },
    [onActivate],
  );

  // Loading state
  if (loading) {
    return (
      <div className={`flex flex-col h-full ${className}`}>
        {showSearch && (
          <div className="shrink-0 px-2 py-1.5 border-b">
            <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>加载中...</span>
            </div>
          </div>
        )}
        <div className="flex-1 flex items-center justify-center">
          <Spinner size="md" text="加载中..." />
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className={`flex flex-col h-full ${className}`}>
        <div className="flex-1 flex items-center justify-center text-destructive">
          <span>Error: {error}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col h-full ${className}`}>
      {/* Toolbar */}
      {(showSearch || toolbarExtras) && (
        <div className="shrink-0 px-2 py-1.5 border-b flex items-center gap-1.5">
          {toolbarExtras}
          {showSearch && (
            <div className="relative flex-1">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
              <input
                className="w-full h-7 pl-7 pr-7 text-xs border rounded bg-background"
                placeholder={searchPlaceholder}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button
                  className="absolute right-1 top-1/2 -translate-y-1/2 h-4 w-4 flex items-center justify-center rounded hover:bg-accent"
                  onClick={() => setSearchTerm("")}
                >
                  <X className="h-2.5 w-2.5 text-muted-foreground" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tree container */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 overflow-hidden"
        style={{ minHeight: 0 }}
      >
        {data.length === 0 && searchTerm ? (
          <div className="px-2 py-4 text-xs text-muted-foreground text-center">
            {emptyText ?? `无匹配结果"${searchTerm}"`}
          </div>
        ) : data.length === 0 ? (
          <div className="px-2 py-4 text-xs text-muted-foreground text-center">
            {emptyText ?? "无数据"}
          </div>
        ) : (
          <Tree
            ref={treeRef}
            data={data}
            width={Math.max(1, width)}
            height={Math.max(1, height)}
            idAccessor={idAccessor}
            onActivate={handleActivate}
            selection={selection ?? undefined}
            initialOpenState={initialOpenState}
            searchTerm={searchTerm || undefined}
            searchMatch={searchMatch ? (node, term) => searchMatch(node.data, term) : undefined}
            rowHeight={rowHeight}
            indent={indent}
            overscanCount={5}
            openByDefault={false}
            disableDrag
            disableDrop
            disableEdit
          >
            {children}
          </Tree>
        )}
      </div>
    </div>
  );
}
