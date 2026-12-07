import { useState, useCallback, useRef, useMemo, createContext, useContext } from "react";
import { Tree, type NodeApi, type NodeRendererProps } from "react-arborist";
import { cn } from "~/lib/utils";
import { useTreeDimensions } from "~/hooks/use-tree-dimensions";

import type { TreeNode } from "~/lib/tree-items";
import { Input } from "~/components/ui/input";
import { TruncatedWithTooltip } from "~/components/ui/truncated-with-tooltip";
import { TooltipProvider } from "~/components/ui/tooltip";
import {
  ChevronArrow,
  FolderOpenIcon,
  FolderClosedIcon,
  FileSheetIcon,
} from "~/components/ui/tree-icons";

// ── Tree width context (passed to node renderer for overflow detection) ──

const TreeWidthCtx = createContext(0);

export interface FileTreeProps {
  items: TreeNode[];
  activePath?: string;
  onSelect: (node: TreeNode) => void;
}

function extractFileName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || parts[parts.length - 2] || path;
}

/** 节点在 react-arborist 中的唯一 id：copy 成员叶子用 path|memberFile（避免与源叶子/跨源撞车），
 *  其余沿用 path/group/label。 */
function idOf(node: TreeNode): string {
  if (node.memberFile) return `${node.path}|${node.memberFile}`;
  return node.path ?? node.group ?? node.label;
}

// ── Search helpers ──

function matchesSearch(node: TreeNode, term: string): boolean {
  const lower = term.toLowerCase();
  if (node.label.toLowerCase().includes(lower)) return true;
  const name = node.memberFile
    ? extractFileName(node.memberFile)
    : node.path && extractFileName(node.path);
  if (name && name.toLowerCase().includes(lower)) return true;
  if (node.children) {
    return node.children.some((c) => matchesSearch(c, term));
  }
  return false;
}

function filterTree(items: TreeNode[], term: string): TreeNode[] {
  if (!term) return items;
  return items
    .map((node) => {
      if (!node.children) {
        return matchesSearch(node, term) ? node : null;
      }
      const filteredChildren = node.children ? filterTree(node.children, term) : [];
      const matchSelf = node.label.toLowerCase().includes(term.toLowerCase());
      if (matchSelf || filteredChildren.length > 0) {
        return {
          ...node,
          children: matchSelf ? node.children : filteredChildren,
        };
      }
      return null;
    })
    .filter(Boolean) as TreeNode[];
}

// ── Ancestor resolution for activePath ──

function getAncestorIds(items: TreeNode[], target: string): string[] {
  const ids: string[] = [];
  function walk(nodes: TreeNode[]): boolean {
    for (const node of nodes) {
      if (idOf(node) === target) return true;
      if (node.children && walk(node.children)) {
        ids.unshift(idOf(node));
        return true;
      }
    }
    return false;
  }
  walk(items);
  return ids;
}

// ── Custom node renderer ──

function FileTreeNodeRenderer({ node, style, dragHandle }: NodeRendererProps<TreeNode>) {
  const isSelected = node.isSelected;
  const treeWidth = useContext(TreeWidthCtx);

  // Constrain node name width so useOverflow detects truncation despite
  // react-arborist's min-width:max-content on rows.
  // treeWidth is the tree viewport width; subtract indent + icons + padding.
  const nodeNameMaxWidth = treeWidth > 0
    ? treeWidth - (parseFloat(String(style?.paddingLeft ?? "0"))) - 48
    : undefined;

  // Branch node
  if (node.isInternal) {
    return (
      <div
        ref={dragHandle}
        style={style}
        className={cn(
          "flex w-full items-center gap-1 rounded-sm px-1 py-1 text-sm",
          isSelected
            ? "bg-accent text-accent-foreground font-medium"
            : "text-foreground hover:bg-muted",
        )}
      >
        <span className="inline-flex items-center gap-1 whitespace-nowrap min-w-0">
          {/* Toggle chevron */}
          <span
            onClick={(e) => {
              e.stopPropagation();
              node.toggle();
            }}
            className="cursor-pointer"
          >
            <ChevronArrow open={node.isOpen} />
          </span>

          {node.isOpen ? <FolderOpenIcon /> : <FolderClosedIcon />}

          <TruncatedWithTooltip className="font-mono text-xs" maxWidth={nodeNameMaxWidth}>
            {node.data.label}
          </TruncatedWithTooltip>
        </span>

        {node.data.badge > 0 && (
          <span className="ml-auto inline-flex items-center justify-center w-5 h-5 text-xs rounded-full bg-destructive/10 text-destructive shrink-0">
            {node.data.badge}
          </span>
        )}
      </div>
    );
  }

  // Leaf node
  return (
    <div
      ref={dragHandle}
      style={style}
      className={cn(
        "flex w-full items-center gap-1 rounded-sm px-1 py-1 text-sm",
        isSelected
          ? "bg-accent text-accent-foreground font-medium"
          : "text-foreground hover:bg-muted",
      )}
    >
      <span className="inline-flex items-center gap-1 whitespace-nowrap min-w-0">
        {/* Spacer to align with branch chevron */}
        <span className="inline-block w-4 shrink-0" />

        <FileSheetIcon />

        <TruncatedWithTooltip
          className="font-mono text-xs"
          maxWidth={nodeNameMaxWidth}
          tooltipContent={node.data.folderEntry && node.data.path ? node.data.path : undefined}
        >
          {node.data.folderEntry && node.data.label
            ? node.data.label
            : extractFileName(node.data.memberFile ?? node.data.path ?? "")}
        </TruncatedWithTooltip>
      </span>

      {node.data.badge > 0 && (
        <span className="ml-auto inline-flex items-center justify-center w-5 h-5 text-xs rounded-full bg-destructive/10 text-destructive shrink-0">
          {node.data.badge}
        </span>
      )}
    </div>
  );
}

// ── Main component ──

export function FileTree({ items, activePath, onSelect }: FileTreeProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const { width, height } = useTreeDimensions(containerRef);

  const filtered = filterTree(items, searchQuery);

  // Handle node activation (click)
  const handleActivate = useCallback(
    (node: NodeApi<TreeNode>) => {
      if (node.isLeaf) {
        onSelect(node.data);
      }
      if (node.isInternal) {
        node.toggle();
      }
    },
    [onSelect],
  );

  // Compute initial open state from activePath ancestors (mount only)
  const initialOpenState = useMemo(() => {
    if (!activePath) return undefined;
    const ids = getAncestorIds(items, activePath);
    if (ids.length === 0) return undefined;
    return ids.reduce<Record<string, boolean>>((acc, id) => {
      acc[id] = true;
      return acc;
    }, {});
    // 豁免：**有意 mount-only**（见上注释）——这是树的"初始展开态"，随 activePath 重算
    // 会在每次导航时重新展开分支、吞掉用户的手动折叠，属于行为变更而非修复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Search match function for Arborist (used when searchTerm is set)
  const searchMatch = useCallback(
    (node: NodeApi<TreeNode>, term: string) => {
      const lower = term.toLowerCase();
      if (node.data.label.toLowerCase().includes(lower)) return true;
      const name = node.data.memberFile
        ? extractFileName(node.data.memberFile)
        : node.data.path && extractFileName(node.data.path);
      if (name && name.toLowerCase().includes(lower)) return true;
      return false;
    },
    [],
  );

  return (
    <div className="flex flex-col h-full gap-1 min-h-0">
      {/* Search input */}
      <div className="relative shrink-0">
        <Input
          placeholder="Search sources..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="h-7 text-xs pr-7"
        />
        <svg
          className="absolute right-1.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" />
        </svg>
      </div>

      {/* Tree */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 overflow-hidden"
        style={{ minHeight: 0 }}
      >
        {filtered.length === 0 && searchQuery ? (
          <div className="px-2 py-4 text-xs text-muted-foreground text-center">
            No sources match &quot;{searchQuery}&quot;
          </div>
        ) : (
          <TreeWidthCtx.Provider value={width}>
            <TooltipProvider delayDuration={200}>
              <Tree
                data={filtered}
                width={Math.max(1, width)}
                height={Math.max(1, height)}
                idAccessor={(node: TreeNode) => idOf(node)}
                onActivate={handleActivate}
                selection={activePath}
                initialOpenState={initialOpenState}
                searchTerm={searchQuery || undefined}
                searchMatch={searchMatch}
                rowHeight={28}
                indent={16}
                overscanCount={5}
                openByDefault={false}
                disableDrag
                disableDrop
                disableEdit
                disableSelect={(data: TreeNode) => !!data.children}
              >
                {FileTreeNodeRenderer}
              </Tree>
            </TooltipProvider>
          </TreeWidthCtx.Provider>
        )}
      </div>
    </div>
  );
}
