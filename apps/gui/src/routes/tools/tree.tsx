// ── 工具区:树（FlatNode JSON）──
// 组件直挂类工具：自带 JSON 文件选择（FileReader，浏览器/Tauri 均可）+ TreeView

import { useCallback, useRef, useState, type ChangeEvent } from "react";
import { ArrowLeft, Upload, GitBranch } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "~/components/ui/button";
import { TreeView, type FlatNode } from "~/components/tree-view";
import type { ToolDef } from "./tool-definitions";

export function TreeTool({ def }: { def: ToolDef }) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<FlatNode[] | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  const handleChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result as string);
        const nodes: FlatNode[] = Array.isArray(parsed) ? parsed : [parsed as FlatNode];
        setData(nodes);
        setFileName(file.name);
      } catch {
        /* 忽略解析失败 */
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }, []);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* 工具栏 */}
      <div className="shrink-0 flex items-center gap-3 px-3 py-1.5 border-b bg-muted/20">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 shrink-0"
          onClick={() => navigate("/tools")}
          aria-label="返回工具区"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".json"
          className="hidden"
          data-testid="tree-file-input"
          onChange={handleChange}
        />
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          data-testid="tree-file-btn"
          onClick={() => inputRef.current?.click()}
        >
          <Upload className="h-3.5 w-3.5" />
          选择 JSON
        </Button>
        {fileName && (
          <span className="text-xs text-muted-foreground truncate max-w-40">{fileName}</span>
        )}
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground">{def.label}</span>
      </div>

      {/* 内容 */}
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {data ? (
          <TreeView key={fileName} externalTreeData={data} />
        ) : (
          <div className="flex items-center justify-center h-full text-muted-foreground">
            <div className="flex flex-col items-center gap-2">
              <GitBranch className="h-8 w-8 text-muted-foreground/40" />
              <span className="text-sm">请选择文件</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}