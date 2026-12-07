import type { ReportSource } from "~/lib/report";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Folder } from "lucide-react";
import { formatBytes, fileName } from "../_shared";

export interface FolderViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// ── Component ──
// 文件夹源（render="folder-view"）：渲染 report.json 自带的 `source.files` 成员清单。
// 纯展示、零 IO —— 素材全部来自采集端声明的 files 字段（自描述契约）。

export function FolderViewRenderer({ source }: FolderViewRendererProps) {
  const files = source.files ?? [];

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
        <Folder className="size-6" />
        <p className="text-sm">此文件夹无已复制成员文件</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <header className="flex items-center gap-2 border-b px-4 py-2 shrink-0 text-xs text-muted-foreground">
        <Folder className="size-4" />
        <span className="font-mono truncate">{source.path}</span>
        <span className="text-border shrink-0">|</span>
        <span className="shrink-0">{files.length} 个文件</span>
      </header>

      {/* File list */}
      <div className="flex-1 overflow-auto min-h-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>文件名</TableHead>
              <TableHead className="w-32 text-right">大小</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.map((f) => (
              <TableRow key={f.path}>
                <TableCell className="font-mono text-xs">{fileName(f.path)}</TableCell>
                <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                  {formatBytes(f.size)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
