// ── 工具详情分发页（/tools/:id）──
// renderer 类 → 通用脚手架；component 类 → 组件直挂

import { useParams } from "react-router-dom";
import { getToolDef } from "./tool-definitions";
import { ToolScaffold } from "./tool-scaffold";

export default function ToolDetail() {
  const { id } = useParams<{ id: string }>();
  const def = id ? getToolDef(id) : undefined;

  if (!def) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        未知工具：<code className="ml-1 font-mono bg-muted px-1 rounded">{id}</code>
      </div>
    );
  }

  if (def.render) return <ToolScaffold def={def} />;

  const Comp = def.component!;
  return <Comp def={def} />;
}