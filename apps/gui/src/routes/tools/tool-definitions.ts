// ── 工具区声明表（渲染器卡派生自 renderers/index 的 RENDERER_DEFS）──
// 唯一事实源在 renderers/index.tsx：新增渲染器在那里加一项，工具卡自动出现。
// 附卡仅保留「树（FlatNode JSON 查看）」（TreeTool）——无 manifest 渲染器值、组件直挂。
// 每工具页同构：选文件 → 合成 ReportSource → 挂正式渲染器（或组件直挂）。

import { type ComponentType } from "react";
import { GitBranch, type LucideIcon } from "lucide-react";
import { RENDERER_DEFS, memberRendererForPath } from "~/renderers/index";
import { TreeTool } from "./tree";

export interface ToolDef {
  /** 路由段：/tools/:id */
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Tauri 文件对话框扩展名（renderer 类） */
  filterExtensions?: string[];
  /** renderer 类：正式渲染器 render 值；component 类为 undefined */
  render?: string;
  /** 合成 ReportSource 的 module 值 */
  module?: string;
  /** 组件直挂类：自定义工具组件（自带选文件） */
  component?: ComponentType<{ def: ToolDef }>;
}

/** 渲染器卡：以 RENDERER_DEFS 为唯一来源与顺序 */
export const RENDERER_TOOL_DEFS: ToolDef[] = RENDERER_DEFS.map((d) => ({
  id: d.module,
  label: d.label,
  description: d.description,
  icon: d.icon,
  filterExtensions: d.extensions,
  render: d.render,
  module: d.module,
}));

/** 完整工具区清单：渲染器派生卡 + 组件直挂附卡（树） */
export const TOOL_DEFINITIONS: ToolDef[] = [
  ...RENDERER_TOOL_DEFS,
  { id: "tree", label: "树", description: "树形 JSON（FlatNode）查看", icon: GitBranch, component: TreeTool },
];

export function getToolDef(id: string): ToolDef | undefined {
  return TOOL_DEFINITIONS.find((d) => d.id === id);
}

/**
 * 路径 → 该由哪个工具卡打开（供首页拖入单文件时分流）。
 * 扩展名认领表取自渲染器注册表（`memberRendererForPath`，唯一事实源，数组顺序即优先级）；
 * **没有认领者返回 undefined**——调用方据此改走 `load_archive`（无扩展名多半是目录）。
 * 工具 id 与 `RENDERER_DEFS.module` 同源（见上 `RENDERER_TOOL_DEFS`）。
 */
export function toolIdForPath(path: string): string | undefined {
  const render = memberRendererForPath(path)?.render;
  if (!render) return undefined;
  return RENDERER_TOOL_DEFS.find((d) => d.render === render)?.id;
}
