// ── Tree View (FlatNode JSON, react-arborist) ──
// 从 routes/verify.tsx 拆分：独立组件模块，未传 externalTreeData 时默认加载 /test-data/100k-tree.json

import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
} from "react";
import { Tree, type NodeRendererProps } from "react-arborist";
import { File, Folder, FolderOpen } from "lucide-react";

const TREE_PATH = "/test-data/100k-tree.json";

export interface FlatNode {
  id: string;
  name: string;
  children?: FlatNode[];
}

export function TreeView({ externalTreeData: extData }: { externalTreeData?: FlatNode[] } = {}) {
  const [treeData, setTreeData] = useState<FlatNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadTime, setLoadTime] = useState<number | null>(null);
  const startTimeRef = useRef(0);
  const [totalNodes, setTotalNodes] = useState(0);

  // Tree container dimensions (react-arborist needs numeric px, not %)
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const [treeDims, setTreeDims] = useState({ width: 0, height: 0 });

  // Count total nodes recursively
  const countNodes = useCallback((ns: FlatNode[]): number => {
    let c = 0;
    for (const n of ns) {
      c += 1;
      if (n.children) c += countNodes(n.children);
    }
    return c;
  }, []);

  useEffect(() => {
    if (extData) {
      setTreeData(extData);
      setTotalNodes(countNodes(extData));
      setLoadTime(0);
      setError(null);
      return;
    }

    let cancelled = false;
    startTimeRef.current = performance.now();

    fetch(TREE_PATH)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: unknown) => {
        if (cancelled) return;
        // Generator writes a single root object; react-arborist expects an array
        const nodes: FlatNode[] = Array.isArray(data) ? data : [data as FlatNode];
        setTreeData(nodes);
        setTotalNodes(countNodes(nodes));
        setLoadTime(performance.now() - startTimeRef.current);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });

    return () => { cancelled = true; };
  }, [extData, countNodes]);

  // Measure tree container via ResizeObserver.
  // Depends on treeData: runs ONLY after data loads and the tree container is in DOM.
  // Without this, the layout effect fires during the loading state (treeData===null)
  // when the container doesn't exist yet, and never fires again (deps were []).
  useLayoutEffect(() => {
    const el = treeContainerRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setTreeDims(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };

    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [treeData]);

  const NodeRenderer = useCallback(({ node, style, dragHandle }: NodeRendererProps<FlatNode>) => {
    return (
      <div
        ref={dragHandle}
        style={style}
        className="flex items-center gap-1 text-sm truncate cursor-pointer"
        onClick={() => node.toggle()}
      >
        {/* Expand/collapse arrow */}
        {node.data.children ? (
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
        {node.data.children ? (
          node.isOpen
            ? <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
            : <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <File className="h-4 w-4 shrink-0 text-muted-foreground/50" />
        )}
        <span className="truncate">{node.data.name}</span>
      </div>
    );
  }, []);

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-destructive">
        {error}
      </div>
    );
  }

  if (!treeData) {
    return (
      <div className="flex items-center justify-center h-full" role="status">
        <div className="flex flex-col items-center gap-2">
          <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full" />
          <span className="text-sm text-muted-foreground">加载数据...</span>
        </div>
      </div>
    );
  }

  if (treeData.length === 0) {
    return <div className="flex items-center justify-center h-full text-muted-foreground">空树</div>;
  }

  return (
    <div className="flex flex-col h-full">
      {loadTime !== null && (
        <div className="shrink-0 px-2 py-0.5 text-xs text-muted-foreground border-b flex items-center gap-1.5">
          <span>共 {totalNodes.toLocaleString()} 节点</span>
          <span className="text-border">|</span>
          <span>加载耗时 {(loadTime).toFixed(0)}ms</span>
        </div>
      )}
      <div ref={treeContainerRef} className="flex-1 min-h-0 overflow-hidden p-2">
        {treeDims.width > 0 && treeDims.height > 0 && (
          <Tree
            data={treeData}
            idAccessor={(node) => node.id}
            openByDefault={false}
            rowHeight={28}
            indent={16}
            overscanCount={5}
            width={treeDims.width}
            height={treeDims.height}
            disableDrag
            disableDrop
            disableEdit
          >
            {NodeRenderer}
          </Tree>
        )}
      </div>
    </div>
  );
}

export default TreeView;