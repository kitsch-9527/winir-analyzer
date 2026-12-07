// ── 文件树渲染器（render="file-tree-view"）──
// 两种输入源（同一树 UI）：
//   1) 文本树（采集端 fileTree.log 的 ASCII 树，*不是* JSON）
//   2) JSON 树（backup-tree.json，BackupFileNode 结构，工具区 .json 文件）
// 两者都由纯函数 `parseFileTree(text, isJson)` 解析：JSON 树优先，失败落文本树兜底。
// 取数走 text pipeline（loadTextLines，Application 层），本组件不直接触碰 Tauri API（C4）。
//
// 取数三态（loading / error / data + cancel 语义）交给共享 hook `useAsyncData`；
// 解析是纯函数，在 loader 里一次算完。

import { useAsyncData } from "~/hooks/use-async-data";
import type { ReportSource } from "~/lib/report";
import { loadTextOperator, loadTextLines } from "~/pipelines/text";
import { FileTreeView } from "~/components/file-tree-view";
import { parseFileTree } from "./parse";

export interface FileTreeViewRendererProps {
  source: ReportSource;
  reportRoot: string;
}

// 文本树一般很小（采集端 3KB 级）；单次拉取上限 = text_store clamp 的 500 行。
const MAX_LINES = 500;

export function FileTreeViewRenderer({ source, reportRoot }: FileTreeViewRendererProps) {
  const isJson = /.json$/i.test(source.path);

  const { data, error, loading } = useAsyncData(
    async () => {
      const { sessionId } = await loadTextOperator(reportRoot, source.path, source.encoding);
      const payload = await loadTextLines(sessionId, 0, MAX_LINES);
      const tree = parseFileTree(payload.lines.join("\n"), isJson);
      if (!tree) throw new Error("无法解析文件树（既非 JSON 树也非文本树）");
      return tree;
    },
    [reportRoot, source.path, isJson],
    "文件树加载失败",
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        文件树加载中…
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-destructive p-6">
        {error}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        文件树为空
      </div>
    );
  }

  // 与 reg-view 一致：渲染器直接挂载，全高由内部 flex h-full 链 + absolute inset-0 面板保证
  return <FileTreeView externalTreeData={data} />;
}
