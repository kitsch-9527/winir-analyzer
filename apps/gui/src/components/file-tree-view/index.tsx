// ── File Tree View (backup tree browser — folders left, files right) ──
// 从 routes/verify.tsx + verify-virtual-filetree.tsx 拆分：
// BackupFileNode + FileTreeView（来自 verify.tsx），FileRow/FILE_COLUMNS/FileListTable（来自 verify-virtual-filetree.tsx）
// 未传 externalTreeData 时默认加载 /test-data/backup-tree.json

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from "react";
import { Tree, type NodeApi, type NodeRendererProps } from "react-arborist";
import type { ColumnDef } from "@tanstack/react-table";
import { Folder, FolderOpen } from "lucide-react";
import { VirtualTable } from "~/components/VirtualTable";
import { Card, CardContent } from "~/components/ui/card";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "~/components/ui/resizable";

const FILE_TREE_PATH = "/test-data/backup-tree.json";

// ── File list (VirtualTable) ──
// 原 verify-virtual-filetree.tsx：VirtualTable 版文件列表，替换 AG Grid 文件列表部分

// 文件行类型
export interface FileRow {
  filename: string;
  file_size: string;
  time: string;
}

export const FILE_COLUMNS: ColumnDef<Record<string, string>>[] = [
  { id: "filename", accessorKey: "filename", header: "文件名", size: 250, minSize: 120, maxSize: 600, enableSorting: true },
  { id: "file_size", accessorKey: "file_size", header: "大小", size: 100, minSize: 60, maxSize: 200, enableSorting: true },
  { id: "time", accessorKey: "time", header: "时间", size: 160, minSize: 60, maxSize: 300, enableSorting: true },
];

interface FileListTableProps {
  fileRows: FileRow[];
  selectedFolderPath: string | null;
  /** 由 FileTreeView 传入，仅供展示用途（VirtualTable 不使用） */
  rootPath?: string;
}

export function FileListTable({ fileRows, selectedFolderPath }: FileListTableProps) {
  // ── PageLoader ──

  const loadPage = useCallback(
    async (offset: number, limit: number) => {
      const slice = fileRows.slice(offset, offset + limit);
      const rows = slice.map((row) => ({
        filename: row.filename,
        file_size: row.file_size,
        time: row.time,
      }));
      return { rows, total: fileRows.length };
    },
    [fileRows],
  );

  // ── VirtualTable ──

  // ── Empty state ──

  if (selectedFolderPath === null) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        请选择一个文件夹
      </div>
    );
  }

  if (fileRows.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        该文件夹无文件
      </div>
    );
  }

  return (
    <VirtualTable
      columns={FILE_COLUMNS}
      loadPage={loadPage}
      pageSize={500}
      // 文件夹切换（fileRows 变化）→ 重查
      reloadDeps={[fileRows]}
    />
  );
}

// ── File Tree View (backup tree browser — folders left, files right) ──

export interface BackupFileNode {
  metadata: {
    type: "folder" | "file";
    path: string;
    file_size?: string;
    time?: string;
  };
  children: BackupFileNode[];
}

/** 仅含文件夹的树节点（外提到模块层：`buildFolderTree` 与组件都引用它）。 */
interface FolderNode {
  id: string;
  name: string;
  children: FolderNode[];
}

/** 纯递归：BackupFileNode 森林 → FolderNode 森林（模块层函数——放进组件会被每次渲染重建，
 *  useMemo 依赖它就形同虚设）。 */
function buildFolderTree(nodes: BackupFileNode[], parentPath: string): FolderNode[] {
  return nodes
    .filter((n) => n.metadata.type === "folder")
    .map((folder) => {
      const path = parentPath ? `${parentPath}/${folder.metadata.path}` : folder.metadata.path;
      return {
        id: path,
        name: folder.metadata.path.split("/").pop()!,
        children: buildFolderTree(folder.children, path),
      };
    });
}

/** 根相对文件夹路径：root 自身 → ""；子目录 → "bin" / "bin/hrCtxMenu"（与 folderMap/treeData id 同一套坐标系）。 */
export function resolveRelativePath(
  root: BackupFileNode,
  target: BackupFileNode,
  parent = "",
): string | null {
  if (root === target) return parent;
  for (const c of root.children ?? []) {
    if (c === target) return parent ? `${parent}/${c.metadata.path}` : c.metadata.path;
    const found = resolveRelativePath(c, target, parent ? `${parent}/${c.metadata.path}` : c.metadata.path);
    if (found !== null) return found;
  }
  return null;
}

export function FileTreeView({ externalTreeData: extData }: { externalTreeData?: BackupFileNode } = {}) {
  const [rootNode, setRootNode] = useState<BackupFileNode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadTime, setLoadTime] = useState<number | null>(null);
  const startTimeRef = useRef(0);

  const [selectedFolderPath, setSelectedFolderPath] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<BackupFileNode[]>([]);

  const treeContainerRef = useRef<HTMLDivElement>(null);
  const [treeDims, setTreeDims] = useState({ width: 0, height: 0 });

  // Auto-select first folder that has files
  const autoSelect = useCallback((data: BackupFileNode) => {
    function findFirstWithFiles(n: BackupFileNode): BackupFileNode | null {
      if (n.metadata.type === "folder") {
        const ownFiles = n.children?.filter((c) => c.metadata.type === "file") || [];
        if (ownFiles.length > 0) return n;
        for (const c of n.children || []) {
          const found = findFirstWithFiles(c);
          if (found) return found;
        }
      }
      return null;
    }
    const first = findFirstWithFiles(data);
    if (first) {
      // 根相对路径：根 → ""（避免右栏头部 "根\根" 重复）；子目录 → "bin" 等
      setSelectedFolderPath(resolveRelativePath(data, first));
      setSelectedFiles(first.children?.filter((c) => c.metadata.type === "file") || []);
    }
  }, []);

  useEffect(() => {
    if (extData) {
      setRootNode(extData);
      setLoadTime(0);
      setError(null);
      autoSelect(extData);
      return;
    }

    let cancelled = false;
    startTimeRef.current = performance.now();
    fetch(FILE_TREE_PATH)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: BackupFileNode) => {
        if (cancelled) return;
        setRootNode(data);
        setLoadTime(performance.now() - startTimeRef.current);
        autoSelect(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [extData, autoSelect]);

  // Measure tree container
  useLayoutEffect(() => {
    const el = treeContainerRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setTreeDims((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      } else if (rafId === null) {
        // 退化尺寸（首帧/面板动画中）：下一帧重试，避免树高度异常空白
        rafId = requestAnimationFrame(() => { rafId = null; measure(); });
      }
    };
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => { if (rafId !== null) cancelAnimationFrame(rafId); ro.disconnect(); };
  }, [rootNode]);

  // ── Recursively build tree data (folders only) ──

  const treeData: FolderNode[] = useMemo(() => {
    if (!rootNode) return [];
    const rootDir = rootNode.metadata.path.split("\\").pop() || rootNode.metadata.path;
    return [
      {
        id: "__root__",
        name: rootDir,
        children: buildFolderTree(rootNode.children, ""),
      },
    ];
  }, [rootNode]);

  // ── Pre-build folder lookup map (fullPath → BackupFileNode) ──

  const folderMap = useMemo(() => {
    const map = new Map<string, BackupFileNode>();
    function walk(nodes: BackupFileNode[], parentPath: string) {
      for (const n of nodes) {
        if (n.metadata.type === "folder") {
          const fullPath = parentPath ? `${parentPath}/${n.metadata.path}` : n.metadata.path;
          map.set(fullPath, n);
          walk(n.children, fullPath);
        }
      }
    }
    if (rootNode) walk(rootNode.children, "");
    return map;
  }, [rootNode]);

  // Folder selection → populate right panel with direct file children
  const handleSelect = useCallback(
    (nodes: NodeApi<FolderNode>[]) => {
      const selected = nodes[0];
      if (!selected || selected.data.id === "__root__") return;
      const fullPath = selected.data.id;
      setSelectedFolderPath(fullPath);
      const folder = folderMap.get(fullPath);
      if (folder) {
        const files = folder.children?.filter((c) => c.metadata.type === "file") || [];
        setSelectedFiles(files);
      } else {
        setSelectedFiles([]);
      }
    },
    [folderMap],
  );

  // Tree node renderer (folders only)
  const folderRenderer = useCallback(
    ({ node, style, dragHandle }: NodeRendererProps<FolderNode>) => {
      const hasChildren = node.data.children && node.data.children.length > 0;
      return (
        <div
          ref={dragHandle}
          style={style}
          className={`flex items-center gap-1 text-sm truncate cursor-pointer rounded-sm px-1 ${
            node.isSelected ? "bg-accent text-accent-foreground font-medium" : "hover:bg-muted"
          }`}
          onClick={() => node.toggle()}
        >
          {/* Expand/collapse arrow */}
          {hasChildren ? (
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
          {node.isOpen ? (
            <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{node.data.name}</span>
        </div>
      );
    },
    [],
  );

  const fileRows = useMemo(
    () =>
      selectedFiles.map((f) => ({
        filename: f.metadata.path,
        file_size: f.metadata.file_size || "",
        time: f.metadata.time || "",
      })),
    [selectedFiles],
  );

  if (error) {
    return <div className="flex items-center justify-center h-full text-destructive">{error}</div>;
  }

  if (!rootNode) {
    return (
      <div className="flex items-center justify-center h-full" role="status">
        <div className="flex flex-col items-center gap-2">
          <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full" />
          <span className="text-sm text-muted-foreground">加载数据...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-2 p-2">
      {loadTime !== null && (
        <div className="shrink-0 text-xs text-muted-foreground flex items-center gap-1.5 px-1">
          <span>根目录: {rootNode.metadata.path}</span>
          <span className="text-border">|</span>
          <span>{folderMap.size} 个文件夹</span>
          <span className="text-border">|</span>
          <span>加载耗时 {(loadTime).toFixed(0)}ms</span>
        </div>
      )}

      <ResizablePanelGroup direction="horizontal" className="flex-1 min-h-0">
        {/* Left: Folder tree（高度模式参考 reg-view：relative h-full + absolute inset-0） */}
        <ResizablePanel defaultSize={30} minSize={15}>
          <Card className="relative h-full min-h-0 p-0 overflow-hidden border border-border/50">
            <div className="shrink-0 px-2 py-0.5 text-xs text-muted-foreground border-b">文件夹</div>
            <div className="relative flex-1 min-h-0">
              <CardContent className="absolute inset-0 overflow-hidden p-0">
                <div ref={treeContainerRef} className="absolute inset-0 overflow-hidden" style={{ scrollbarGutter: "stable" }}>
                  {treeDims.width > 0 && treeDims.height > 0 && (
                    <Tree
                      data={treeData}
                      width={Math.max(1, treeDims.width)}
                      height={Math.max(1, treeDims.height)}
                      idAccessor={(n) => n.id}
                      openByDefault={false}
                      rowHeight={28}
                      indent={16}
                      overscanCount={5}
                      disableDrag
                      disableDrop
                      disableEdit
                      onSelect={handleSelect}
                    >
                      {folderRenderer}
                    </Tree>
                  )}
                </div>
              </CardContent>
            </div>
          </Card>
        </ResizablePanel>

        <ResizableHandle withHandle />

        {/* Right: File list（高度模式参考 reg-view） */}
        <ResizablePanel defaultSize={70} minSize={30}>
          <Card className="relative h-full min-h-0 p-0 overflow-hidden border border-border/50">
            <div className="shrink-0 px-2 py-0.5 text-xs text-muted-foreground border-b flex items-center gap-1.5">
              <span>文件列表</span>
              {selectedFolderPath !== null ? (
                <>
                  <span className="text-border">|</span>
                  <span className="font-mono truncate">{rootNode?.metadata.path}{selectedFolderPath ? `\\${selectedFolderPath.replace(/\//g, "\\")}` : ""}</span>
                  <span className="text-border">|</span>
                  <span>{fileRows.length} 个文件</span>
                </>
              ) : (
                <span className="text-muted-foreground ml-2">请选择一个文件夹</span>
              )}
            </div>
            <div className="relative flex-1 min-h-0">
              <CardContent className="absolute inset-0 overflow-hidden p-0">
                <FileListTable
                  fileRows={fileRows}
                  selectedFolderPath={selectedFolderPath}
                  rootPath={rootNode?.metadata.path}
                />
              </CardContent>
            </div>
          </Card>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}