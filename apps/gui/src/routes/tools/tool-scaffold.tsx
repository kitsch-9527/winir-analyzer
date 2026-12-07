// ── 工具区通用脚手架（renderer 类工具）──
// 选文件（Tauri 对话框）/ 拖入文件（原生拖拽）→ 文件身份写进 URL（?path= 绝对路径）→
// 合成 ReportSource → 挂正式渲染器（resolveRenderer / renderers 注册表）。
// 换文件 → URL 变 → key 变 → 强制重载。
// 文件身份的唯一事实源是 URL（与数据页 /data?root= 同构）：刷新/复制链接不丢文件，
// 首页拖入单文件也只需 navigate("/tools/:id?path=…")。
// 非 Tauri 环境（浏览器 dev / vitest）按钮给「需要 Tauri 环境」提示；拖拽监听自动降级为空。

import { useCallback, useState } from "react";
import { ArrowLeft, Upload } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "~/components/ui/button";
import { resolveRenderer } from "~/renderers/index";
import { pickFile } from "~/lib/dialog";
import { dirname, fileName } from "~/lib/path";
import { useFileDrop } from "~/hooks/use-file-drop";
import { ElevationNotice } from "~/components/elevation-notice";
import type { ReportSource } from "~/lib/report";
import type { ToolDef } from "./tool-definitions";

export interface ToolFile {
  reportRoot: string;
  path: string;
}

/**
 * 绝对路径 → 渲染器要的标识符 `{ source, reportRoot }` 的原料（纯函数，无 IO）。
 * 对话框与原生拖拽都直接给绝对路径，这里只做拆解。
 * 用 `lib/path.ts`（纯字符串）而非 Tauri 的 path API：少一个 Tauri 依赖点（也少一次 IPC），
 * 且反斜杠会被归一为正斜杠（`joinAbs` 本来就按这个约定消费）。
 */
export function splitToolPath(absPath: string): ToolFile {
  return { reportRoot: dirname(absPath), path: fileName(absPath) };
}

function synthSource(def: ToolDef, file: ToolFile): ReportSource {
  return {
    path: file.path,
    module: def.module ?? def.id,
    label: def.label,
    render: def.render ?? "",
    badge: 0,
    duration: 0,
    summary: null,
    error: null,
  };
}

export function ToolScaffold({ def }: { def: ToolDef }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 文件身份 = URL 的 ?path=（唯一事实源）。空 → 未选文件。
  const absPath = searchParams.get("path") ?? "";
  const file = absPath ? splitToolPath(absPath) : null;

  const openPath = useCallback(
    (p: string) => {
      setError(null);
      setSearchParams({ path: p });
    },
    [setSearchParams],
  );

  const handlePick = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const selected = await pickFile({
        filters: [{ name: def.label, extensions: def.filterExtensions ?? [] }],
      });
      if (!selected) return;
      openPath(selected);
    } catch {
      setError("需要 Tauri 环境才能选择文件（浏览器环境无文件路径）");
    } finally {
      setLoading(false);
    }
  }, [def.label, def.filterExtensions, openPath]);

  // 原生拖拽落盘（Windows 上 DOM 收不到文件拖放，见 lib/file-drop.ts 抬头注释）
  const dragActive = useFileDrop({
    onDrop: useCallback(
      (paths: string[]) => {
        if (paths.length > 1) {
          setError("一次只能拖入一个文件");
          return;
        }
        openPath(paths[0]);
      },
      [openPath],
    ),
  });

  if (!def.render) {
    return <div className="flex items-center justify-center h-full text-muted-foreground text-sm">缺少 render 配置</div>;
  }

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
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          data-testid={`tool-file-btn-${def.id}`}
          onClick={handlePick}
          disabled={loading}
        >
          <Upload className="h-3.5 w-3.5" />
          {loading ? "打开中..." : "选择文件"}
        </Button>
        {file && (
          <span className="text-xs text-muted-foreground truncate max-w-56 font-mono" title={file.reportRoot}>
            {file.path}
          </span>
        )}
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground">{def.label}</span>
      </div>

      {/* 内容 */}
      {error ? (
        <div className="flex items-center justify-center h-full text-destructive text-sm">{error}</div>
      ) : file ? (
        <div key={absPath} className={`flex-1 min-h-0 overflow-hidden ${dragActive ? "ring-2 ring-primary ring-inset" : ""}`}>
          {resolveRenderer(synthSource(def, file), file.reportRoot)}
        </div>
      ) : (
        <div
          data-testid={`tool-drop-hint-${def.id}`}
          className={`flex items-center justify-center h-full text-muted-foreground ${
            dragActive ? "ring-2 ring-primary ring-inset bg-accent/40" : ""
          }`}
        >
          <div className="flex flex-col items-center gap-2 max-w-lg px-4">
            <Upload className="h-8 w-8 text-muted-foreground/40" />
            <span className="text-sm">请选择文件，或把文件拖到这里</span>
            {/* 管理员身份运行时 UIPI 会拦掉拖放消息，拖拽必然无反应——先明说 */}
            <ElevationNotice />
          </div>
        </div>
      )}
    </div>
  );
}
