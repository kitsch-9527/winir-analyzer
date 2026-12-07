// ── 注册表值面板（VirtualTable 基座）──
// 已从 AG Grid 迁移到 components/VirtualTable。
// 值显示经 meta.cellRenderer：Dword/Qword 用 text-primary、Binary/Hex 等宽、
// 全部带 title 悬停读全文（固定行高下以截断替代内滚）。

import { useCallback, useMemo } from "react";
import type { RegNode } from "~/lib/generated/RegNode";
import type { RegValueType } from "~/lib/generated/RegValueType";
import {
  VirtualTable,
  PAGE_SIZE_ALL_ROWS,
  type CellRenderer,
  type PageLoader,
} from "~/components/VirtualTable";

interface RegValuePanelProps {
  node: RegNode;
  searchHighlight?: string;
}

/** Split text by query and wrap matches in <mark>. */
function HighlightMatch({ text, query }: { text: string; query?: string }) {
  if (!query) return <>{text}</>;

  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const parts: { text: string; match: boolean }[] = [];
  let idx = 0;

  while (idx < text.length) {
    const pos = lower.indexOf(q, idx);
    if (pos === -1) {
      parts.push({ text: text.slice(idx), match: false });
      break;
    }
    if (pos > idx) {
      parts.push({ text: text.slice(idx, pos), match: false });
    }
    parts.push({ text: text.slice(pos, pos + q.length), match: true });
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

function typeLabel(t: RegValueType): string {
  switch (t) {
    case "Sz": return "REG_SZ";
    case "ExpandSz": return "REG_EXPAND_SZ";
    case "MultiSz": return "REG_MULTI_SZ";
    case "Dword": return "REG_DWORD";
    case "Qword": return "REG_QWORD";
    case "Binary": return "REG_BINARY";
    case "Hex": return "REG_NONE";
  }
}

// ── 单元格渲染（读行内 hl 实现搜索高亮，不依赖闭包，保持列身份稳定）──

const NameCell: CellRenderer = ({ value, row }) => (
  <HighlightMatch text={value} query={row.hl || undefined} />
);

const ValueCell: CellRenderer = ({ row }) => {
  const display = row.valueDisplay;
  const vt = row.valueType;
  const isNumberLike = vt === "Dword" || vt === "Qword";
  const isBinary = vt === "Binary" || vt === "Hex";
  return (
    <span
      title={display}
      className={`whitespace-pre-wrap break-all ${
        isNumberLike ? "text-primary" : ""
      }`}
      style={isBinary ? { fontFamily: "ui-monospace, monospace" } : undefined}
    >
      <HighlightMatch text={display} query={row.hl || undefined} />
    </span>
  );
};

// ── Component ──

export function RegValuePanel({ node, searchHighlight }: RegValuePanelProps) {
  const columns = useMemo(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: "Name",
        size: 200,
        minSize: 120,
        maxSize: 400,
        enableSorting: true,
        meta: { cellRenderer: NameCell },
      },
      {
        id: "typeLabel",
        accessorKey: "typeLabel",
        header: "Type",
        size: 130,
        minSize: 90,
        maxSize: 200,
        enableSorting: true,
      },
      {
        id: "value",
        accessorKey: "valueDisplay",
        header: "Value",
        size: 400,
        minSize: 150,
        maxSize: 600,
        enableSorting: true,
        meta: { cellRenderer: ValueCell },
      },
    ],
    [],
  );

  const rowData = useMemo<Record<string, string>[]>(
    () =>
      node.values.map((v) => ({
        name: v.name === "@" ? "(Default)" : v.name,
        typeLabel: typeLabel(v.value_type),
        valueDisplay: v.display,
        valueType: v.value_type,
        hl: searchHighlight ?? "",
      })),
    [node.values, searchHighlight],
  );

  const loadPage = useCallback<PageLoader>(
    async (offset, limit) => {
      const slice = rowData.slice(offset, offset + limit);
      return { rows: slice, total: rowData.length };
    },
    [rowData],
  );

  if (node.values.length === 0) {
    return (
      <div className="flex items-center justify-center p-6 text-sm text-muted-foreground">
        No values for this key
      </div>
    );
  }

  return (
    <div className="h-full min-h-0">
      <VirtualTable
        columns={columns}
        loadPage={loadPage}
        pageSize={PAGE_SIZE_ALL_ROWS}
        // 数据/搜索亮片到达 → 重查（恒等式已与 loadPage 解耦；reloadDeps 承载重载信号）
        reloadDeps={[rowData]}
        emptyText="No values for this key"
      />
    </div>
  );
}