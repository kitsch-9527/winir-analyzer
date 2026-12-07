// ── 工具区启动页 ──
// 展示全部工具卡（8 渲染器 + SQLite/树/文件树），点卡进 /tools/:id

import { useNavigate } from "react-router-dom";
import { ArrowLeft, Wrench } from "lucide-react";
import { Button } from "~/components/ui/button";
import { TOOL_DEFINITIONS } from "./tool-definitions";

export default function ToolsIndex() {
  const navigate = useNavigate();

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* 工具栏 */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b bg-muted/20">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 shrink-0"
          onClick={() => navigate("/")}
          aria-label="返回主界面"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <Wrench className="h-4 w-4 text-muted-foreground" />
        <span className="text-sm font-medium">工具区</span>
        <span className="text-xs text-muted-foreground">单文件独立分析（不开归档）</span>
        <span className="text-xs text-muted-foreground ml-auto tabular-nums">
          {TOOL_DEFINITIONS.length} 个工具
        </span>
      </div>

      {/* 卡片网格 */}
      <div className="flex-1 overflow-auto p-4">
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
          {TOOL_DEFINITIONS.map((def) => {
            const Icon = def.icon;
            return (
              <button
                key={def.id}
                type="button"
                data-testid={`tool-card-${def.id}`}
                className="flex flex-col items-start gap-2 p-4 rounded-lg border bg-card text-left transition-colors hover:border-primary hover:bg-accent"
                onClick={() => navigate(`/tools/${def.id}`)}
              >
                <Icon className="h-5 w-5 text-muted-foreground" />
                <span className="font-medium">{def.label}</span>
                <span className="text-xs text-muted-foreground line-clamp-2">{def.description}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}