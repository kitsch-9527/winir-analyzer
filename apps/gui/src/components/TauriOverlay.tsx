import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Upload, Wrench } from "lucide-react";

import { pickFile } from "~/lib/dialog";
import { useFileDrop } from "~/hooks/use-file-drop";
import { loadArchive } from "~/pipelines/archive";
import { ElevationNotice } from "~/components/elevation-notice";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Button } from "~/components/ui/button";

// ── 拖入路径判定（纯字符串，不碰 IO）──
// 后端只接受 .zip（application/decompress.rs 只认 zip），.7z/.rar 给明确提示，
// 不再沿用旧 UI 的「.zip, .7z, .rar」过度承诺。
// 真正区分「文件 / 目录」的是后端 load_archive（is_dir / is_file），前端不猜。

const ZIP_RE = /\.zip$/i;
const UNSUPPORTED_ARCHIVE_RE = /\.(7z|rar)$/i;

export function isZipPath(path: string): boolean {
  return ZIP_RE.test(path);
}

export function isUnsupportedArchivePath(path: string): boolean {
  return UNSUPPORTED_ARCHIVE_RE.test(path);
}

/**
 * 单文件 → 该由哪个工具页打开（扩展名认领表在渲染器注册表，唯一事实源）。
 * 动态 import：工具表会连带拉进全部渲染器组件，只有真的拖入单文件时才付这笔 chunk 成本。
 */
async function findToolId(path: string): Promise<string | undefined> {
  try {
    const { toolIdForPath } = await import("~/routes/tools/tool-definitions");
    return toolIdForPath(path);
  } catch {
    return undefined;
  }
}

// 归档装载走 pipelines/archive.ts（C4：invoke 只在 pipelines/）

// ── Tauri dialog helper (lazy import for non-Tauri environments) ──

async function pickFileOrDir(directory: boolean): Promise<string | null> {
  try {
    return await pickFile({
      directory,
      ...(directory ? {} : { filters: [{ name: "Zip archive", extensions: ["zip"] }] }),
    });
  } catch {
    return null;
  }
}

// ── Loading state ──

function LoadingOverlay() {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <Card className="mx-auto max-w-sm w-full text-center" size="sm">
        <CardContent className="pt-6">
          <div className="animate-spin w-8 h-8 border-4 border-primary border-t-transparent rounded-full mx-auto mb-4" />
          <p className="text-sm font-medium text-foreground">Extracting report...</p>
        </CardContent>
      </Card>
    </div>
  );
}

// ── Error state ──
// 拖拽监听挂在组件上（窗口级），所以这里不需要 DOM drop 区——把归档拖到窗口任意位置即可重试。

function ErrorOverlay({ error }: { error: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <Card data-testid="drop-zone" className="mx-auto max-w-sm w-full">
        <CardHeader>
          <CardTitle className="text-destructive">Error</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{error}</p>
          <p className="text-xs text-muted-foreground">
            把 .zip 报告归档拖到窗口任意位置可重试。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

// ── Component ──

export function TauriOverlay() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openArchive = useCallback(
    async (path: string) => {
      setLoading(true);
      setError(null);
      try {
        const root = await loadArchive(path);
        navigate(`/data?root=${encodeURIComponent(root)}`);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Unknown error loading archive");
        setLoading(false);
      }
    },
    [navigate],
  );

  /** 一条路径的完整分流：归档/目录 → load_archive；被渲染器认领的单文件 → 对应工具页。 */
  const openPath = useCallback(
    async (path: string) => {
      if (isUnsupportedArchivePath(path)) {
        setError("当前仅支持 .zip 归档（.7z / .rar 尚未支持）");
        return;
      }
      if (isZipPath(path)) {
        await openArchive(path);
        return;
      }
      const toolId = await findToolId(path);
      if (!toolId) {
        // 无扩展名 / 没有渲染器认领：多半是目录，交给 load_archive 自己 is_dir 判定并给中文错误
        await openArchive(path);
        return;
      }
      navigate(`/tools/${toolId}?path=${encodeURIComponent(path)}`);
    },
    [openArchive, navigate],
  );

  const handlePickFile = useCallback(async () => {
    const path = await pickFileOrDir(false);
    if (path) void openArchive(path);
  }, [openArchive]);

  const handlePickDir = useCallback(async () => {
    const path = await pickFileOrDir(true);
    if (path) void openArchive(path);
  }, [openArchive]);

  const handleToolsClick = useCallback(() => {
    navigate("/tools");
  }, [navigate]);

  // 原生拖拽：Windows 上 dragDropEnabled=true 时 DOM 收不到文件拖放（见 lib/file-drop.ts）
  const dragOver = useFileDrop({
    onDrop: useCallback(
      (paths: string[]) => {
        if (loading) return; // 加载中忽略新拖入，避免重复解压
        if (paths.length > 1) {
          setError("一次只能拖入一个文件或文件夹");
          return;
        }
        void openPath(paths[0]);
      },
      [loading, openPath],
    ),
  });

  // ── Loading state ──

  if (loading) {
    return <LoadingOverlay />;
  }

  // ── Error state ──

  if (error) {
    return <ErrorOverlay error={error} />;
  }

  // ── Idle / initial state ──

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background">
      <Card
        data-testid="drop-zone"
        size="sm"
        className={`mx-auto max-w-lg w-full transition-colors ${
          dragOver ? "ring-2 ring-primary bg-accent" : "ring-1 ring-border bg-card"
        }`}
      >
        <CardHeader className="items-center pb-2">
          <Upload className="size-16 text-muted-foreground/60 mb-2" />
          <CardTitle className="text-xl">Drop report archive to analyze</CardTitle>
          <CardDescription>
            把 .zip 报告归档拖到这里，或选择文件 / 目录
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* 管理员身份运行时 UIPI 会拦掉拖放消息，拖拽必然无反应——先明说 */}
          <div className="mb-3 empty:hidden">
            <ElevationNotice />
          </div>
          <div className="flex justify-center gap-3">
            <Button variant="outline" type="button" onClick={handlePickFile}>
              Select File
            </Button>
            <Button variant="outline" type="button" onClick={handlePickDir}>
              Select Directory
            </Button>
          </div>
          <div className="flex justify-center gap-3 mt-4 pt-4 border-t border-border">
            <button
              type="button"
              data-testid="tools-entry"
              onClick={handleToolsClick}
              className="group flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
            >
              <Wrench className="size-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
              <span className="text-left leading-tight">
                <span className="block font-medium text-foreground">独立分析工具区</span>
                <span className="block text-xs">不开归档，单文件查看 / 分析</span>
              </span>
            </button>
          </div>
          {dragOver && (
            <p className="text-center text-sm font-medium text-primary mt-3">
              Release to import
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
