// ── 渲染器注册表 ──
// 元数据（render / label / description / module / extensions / memberDirect）的**唯一事实源**是
// `renderers.json`。它是**跨语言契约**：Rust 侧 `apps/render-verify/src/check.rs` 直接解析该 JSON，
// 不再刮本文件的源文本（刮取会因注释掉的 render 字面量或间接声明而静默漏判/误判）。
//
// 组件与图标是代码，JSON 存不下，按 render 值在下方 RENDERER_BINDINGS 里绑定；
// 两侧集合必须**完全相等**（模块加载时断言，另有测试）。
//
// KNOWN_RENDERERS / rendererMap / 工具区工具卡 / 成员深链渲染 / memberRender 扩展名兜底
// 全部自 RENDERER_DEFS 派生。**新增渲染器 = 加一条 renderers.json + 加一行 RENDERER_BINDINGS。**

import type { ReactNode } from "react";
import type { ReportSource } from "~/lib/report";
import {
  Archive,
  Braces,
  Copy,
  Cpu,
  Database,
  FileText,
  Folder,
  FolderTree,
  ListTree,
  Table2,
  type LucideIcon,
} from "lucide-react";
import { fileName } from "~/lib/path";
import { assertPluginManifestsCovered } from "~/lib/plugin-registry";
import { CsvTableRenderer } from "./csv-table/index";
import { JsonTableRenderer } from "./json-table/index";
import { TextViewRenderer } from "./text-view/index";
import { RegViewRenderer } from "./reg-view/index";
import { EvtxViewRenderer } from "./evtx-view/index";
import { FolderViewRenderer } from "./folder-view/index";
import { CopyViewRenderer } from "./copy-view/index";
import { SqlitePageRenderer } from "./sqlite-view/index";
import { FileTreeViewRenderer } from "./file-tree-view/index";
import { ProcessViewRenderer } from "./process-view/index";
import rendererMeta from "./renderers.json";

export interface RendererProps {
  source: ReportSource;
  reportRoot: string;
}

export interface RendererDef {
  /** manifest render 值（唯一标识） */
  render: string;
  component: (props: RendererProps) => ReactNode;
  label: string;
  description: string;
  icon: LucideIcon;
  module: string;
  /** 工具区文件选择器扩展名（决定该工具打开哪些后缀；兼作 memberRender 派生源） */
  extensions: string[];
  /** 容器渲染器（folder/copy）不用来渲染单个成员文件 */
  memberDirect?: boolean;
}

/** `renderers.json` 的一项：跨语言共享的元数据（不含组件/图标）。 */
export interface RendererMeta {
  render: string;
  label: string;
  description: string;
  module: string;
  extensions: string[];
  memberDirect?: boolean;
}

/**
 * 代码绑定：按 render 值绑定组件与图标（`renderers.json` 里放不下代码）。
 * key 集合必须与 `renderers.json` 的 render 集合完全相等——见 `buildRendererDefs`。
 */
const RENDERER_BINDINGS: Record<
  string,
  { component: (props: RendererProps) => ReactNode; icon: LucideIcon }
> = {
  "csv-table": { component: (p) => <CsvTableRenderer {...p} />, icon: Table2 },
  "json-table": { component: (p) => <JsonTableRenderer {...p} />, icon: Braces },
  "text-view": { component: (p) => <TextViewRenderer {...p} />, icon: FileText },
  "reg-view": { component: (p) => <RegViewRenderer {...p} />, icon: ListTree },
  "evtx-view": { component: (p) => <EvtxViewRenderer {...p} />, icon: Archive },
  "folder-view": { component: (p) => <FolderViewRenderer {...p} />, icon: Folder },
  "copy-view": { component: (p) => <CopyViewRenderer {...p} />, icon: Copy },
  "process-view": { component: (p) => <ProcessViewRenderer {...p} />, icon: Cpu },
  "sqlite-view": { component: (p) => <SqlitePageRenderer {...p} />, icon: Database },
  "file-tree-view": { component: (p) => <FileTreeViewRenderer {...p} />, icon: FolderTree },
};

/**
 * 合并元数据（JSON）与代码绑定（TSX）→ RENDERER_DEFS。
 *
 * 任一侧多出或缺失都**当场抛错**：漏绑定会让渲染器静默退化成 `FileInfoPanel`，
 * 多余绑定则是死代码——两者都不该靠人眼发现。
 */
function buildRendererDefs(): RendererDef[] {
  const meta: RendererMeta[] = rendererMeta;
  const metaRenders = meta.map((m) => m.render);

  const missingBinding = metaRenders.filter((r) => !(r in RENDERER_BINDINGS));
  const strayBinding = Object.keys(RENDERER_BINDINGS).filter((r) => !metaRenders.includes(r));
  if (missingBinding.length > 0 || strayBinding.length > 0) {
    throw new Error(
      "renderers.json 与 RENDERER_BINDINGS 不一致：" +
        `缺绑定 [${missingBinding.join(", ")}]；多余绑定 [${strayBinding.join(", ")}]`,
    );
  }

  return meta.map((m) => {
    const binding = RENDERER_BINDINGS[m.render];
    return { ...m, component: binding.component, icon: binding.icon };
  });
}

/** 唯一渲染器事实源：新增渲染器只需加一条 `renderers.json` + 一行 `RENDERER_BINDINGS`。 */
export const RENDERER_DEFS: RendererDef[] = buildRendererDefs();

// 插件清单 fail-closed 对账（ADR-0006）：插件声明的 render 必须被上表覆盖，
// 漂移在模块加载时抛错——清单不得腐化成第二张无人对账的注册表。
assertPluginManifestsCovered(RENDERER_DEFS);

export const KNOWN_RENDERERS = RENDERER_DEFS.map((d) => d.render) as readonly string[];

export const rendererMap: Record<string, (props: RendererProps) => ReactNode> = Object.fromEntries(
  RENDERER_DEFS.map((d) => [d.render, d.component]),
);

/** 成员级「打开方式」可选渲染器清单（含容器展示名）；采集场景不可预测，供人工切换。 */
export function memberRendererOptions(): { render: string; label: string }[] {
  return RENDERER_DEFS.filter((d) => d.memberDirect).map((d) => ({ render: d.render, label: d.label }));
}

/** 成员文件可直接渲染的渲染器（容器渲染器排除） */
const MEMBER_RENDERERS: Record<string, (p: RendererProps) => ReactNode> = Object.fromEntries(
  RENDERER_DEFS.filter((d) => d.memberDirect).map((d) => [d.render, d.component]),
);

/** True when the render type has a frontend component registered. */
export function isRenderKnown(render: string): boolean {
  return render in rendererMap;
}

/**
 * 按扩展名找**认领它的成员渲染器**（从 RENDERER_DEFS 派生，唯一事实源）。
 * 优先级 = `renderers.json` 的**数组顺序**（第一个声明了该扩展名的 memberDirect 渲染器胜出），
 * 容器渲染器（memberDirect=false）不参与成员兜底；**没有认领者返回 undefined**
 * ——与 `memberRender` 的 text-view 兜底是两件事：宿主要靠这个区分
 * 「这个文件该走工具页，还是该当目录/归档交给 load_archive」
 * （见 `routes/tools/tool-definitions.ts::toolIdForPath`）。
 * 顺序即优先级：调整 JSON 数组顺序会改变兜底行为，改前看 `index.test.tsx`。
 */
export function memberRendererForPath(path: string): RendererDef | undefined {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (!ext) return undefined;
  return RENDERER_DEFS.find((d) => d.memberDirect && d.extensions.includes(ext));
}

/**
 * 成员 render 兜底：render 已声明就用它，否则按扩展名认领，仍无认领 → text-view。
 */
export function memberRender(f: { render?: string | null; path: string }): string {
  if (f.render) return f.render;
  return memberRendererForPath(f.path)?.render ?? "text-view";
}

/** 解析 source 实际使用的渲染器：render 空/缺失时按 path 扩展名兜底。 */
export function resolveRenderFor(source: Pick<ReportSource, "render" | "path">): string {
  return source.render || memberRender(source);
}

export function resolveRenderer(
  source: ReportSource,
  reportRoot: string,
): ReactNode {
  const render = resolveRenderFor(source);
  const renderFn = rendererMap[render];
  if (!renderFn) {
    return <FileInfoPanel source={source} />;
  }
  return renderFn({ source, reportRoot });
}

/**
 * 直接渲染某个 copy 成员文件（供左侧主文件树深链打开，不经过清单视图）。
 * 在 `source.files` 里按路径找成员，派生其渲染器（缺 render 时按扩展名兜底），
 * 构造成员 source 交由对应叶子渲染器渲染。找不到成员或渲染器未知返回 null。
 */
export function resolveCopyMember(
  source: ReportSource,
  reportRoot: string,
  memberPath: string,
  overrideRender?: string,
): ReactNode | null {
  const file = source.files?.find((f) => f.path === memberPath);
  if (!file) return null;
  const render = overrideRender ?? file.render ?? memberRender(file);
  const renderFn = MEMBER_RENDERERS[render];
  if (!renderFn) return null;
  const memberSource: ReportSource = {
    ...source,
    path: memberPath,
    label: fileName(memberPath),
    render,
    files: undefined,
  };
  return renderFn({ source: memberSource, reportRoot });
}

/** Display source metadata when no renderer is available. */
function FileInfoPanel({ source }: { source: ReportSource }) {
  return (
    <div className="p-6 text-sm text-gray-600">
      <table className="border-separate border-spacing-x-4 border-spacing-y-1.5">
        <tbody>
          <tr>
            <td className="text-gray-400 font-medium">Path</td>
            <td className="font-mono text-gray-800">{source.path || "(无文件)"}</td>
          </tr>
          <tr>
            <td className="text-gray-400 font-medium">Module</td>
            <td className="font-mono">{source.module || "(空)"}</td>
          </tr>
          <tr>
            <td className="text-gray-400 font-medium">Render</td>
            <td className="font-mono">{source.render || "(空)"}</td>
          </tr>
          <tr>
            <td className="text-gray-400 font-medium">Label</td>
            <td>{source.label || "(空)"}</td>
          </tr>
          {source.summary && (
            <tr>
              <td className="text-gray-400 font-medium">Summary</td>
              <td>{source.summary}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
