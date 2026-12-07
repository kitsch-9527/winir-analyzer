import type { ReportSource } from "~/lib/report";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Files } from "lucide-react";
import { formatBytes, fileName } from "../_shared";
import { memberRender } from "../index";

export interface CopyViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// 文件复制证据源（render="copy-view"）：渲染 report.json 自带的 `source.files` 成员清单。
// 纯展示、零 IO —— 素材全部来自采集端声明的 files 字段（自描述契约）。
// 点成员文件由左侧主文件树驱动（data 页调 renderers/index 的 resolveCopyMember
// 直接渲染该成员的叶子渲染器），本清单不再承担行内切换。

export function CopyViewRenderer({ source }: CopyViewRendererProps) {
  const files = source.files ?? [];

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-muted-foreground">
        <Files className="size-6" />
        <p className="text-sm">此文件夹无已复制成员文件</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <header className="flex items-center gap-2 border-b px-4 py-2 shrink-0 text-xs text-muted-foreground">
        <Files className="size-4" />
        <span className="font-medium text-foreground">{source.label}</span>
        <span className="font-mono truncate">{source.path}</span>
        <span className="shrink-0 px-1.5 py-0.5 rounded bg-muted text-muted-foreground border">
          📄 文件复制证据源
        </span>
        <span className="text-border shrink-0">|</span>
        <span className="shrink-0">{files.length} 个文件</span>
      </header>

      {/* File list */}
      <div className="flex-1 overflow-auto min-h-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>文件名</TableHead>
              <TableHead className="w-28">渲染</TableHead>
              <TableHead className="w-32 text-right">大小</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.map((f) => {
              const render = memberRender(f);
              return (
                <TableRow key={f.path}>
                  <TableCell className="font-mono text-xs">{fileName(f.path)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{render}</TableCell>
                  <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                    {formatBytes(f.size)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
