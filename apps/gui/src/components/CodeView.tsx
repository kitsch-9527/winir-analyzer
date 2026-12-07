// ── 代码视图：行号 + 一键复制 + 截断护栏 ──
// XML / JSON 原始数据共用的展示基座（设计文档第 7 节）。
// 高亮用 Prism（markup / json）；prism-tomorrow 主题色被 .evtx-codeview
// 的全局覆盖（index.css）按设计稿换为 GitHub Dark 配色。

import { useMemo, useState } from "react";
import Prism from "prismjs";
import "prismjs/themes/prism-tomorrow.css";
import { copyText } from "~/lib/clipboard";

export interface CodeViewProps {
  /** 完整文本（XML 已重排缩进 / JSON 已格式化）；复制导出的就是它 */
  code: string;
  language: "markup" | "json";
  /** 头部标签文案，默认「N 行」 */
  label?: string;
  /** 超过则截断显示并提示，默认 2000（设计护栏值） */
  maxLines?: number;
  className?: string;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function CodeView({
  code,
  language,
  label,
  maxLines = 2000,
  className = "",
}: CodeViewProps) {
  const [copied, setCopied] = useState(false);

  const { shownCode, totalLines, shownLines } = useMemo(() => {
    const lines = code.split("\n");
    const truncated = lines.length > maxLines;
    const shown = truncated ? lines.slice(0, maxLines) : lines;
    return {
      shownCode: shown.join("\n"),
      totalLines: lines.length,
      shownLines: shown.length,
    };
  }, [code, maxLines]);

  const html = useMemo(() => {
    try {
      return Prism.highlight(shownCode, Prism.languages[language], language);
    } catch {
      return escapeHtml(shownCode);
    }
  }, [shownCode, language]);

  const handleCopy = async () => {
    if (await copyText(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }
  };

  return (
    <div
      className={`evtx-codeview flex min-h-0 flex-col overflow-hidden rounded-lg bg-[#0d1117] text-[#c9d1d9] ${className}`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-[#21262d] bg-[#161b22] px-3 py-1 text-[11px] text-[#8b949e]">
        <span>{label ?? `${totalLines.toLocaleString()} 行`}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="ml-auto rounded border border-[#30363d] px-2 py-0.5 text-[11px] text-[#c9d1d9] transition-colors hover:bg-[#21262d]"
        >
          {copied ? "✓ 已复制" : "⧉ 复制"}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-relaxed">
        <div className="flex min-w-full w-max">
          <div
            aria-hidden
            className="sticky left-0 z-10 select-none border-r border-[#21262d] bg-[#0d1117] px-2 text-right text-[#484f58]"
          >
            {Array.from({ length: shownLines }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <pre
            className="whitespace-pre px-3"
            style={{ margin: 0, background: "transparent" }}
          >
            <code
              className={`language-${language}`}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </pre>
        </div>
      </div>
      {totalLines > shownLines && (
        <div className="shrink-0 border-t border-[#21262d] bg-[#161b22] px-3 py-1 text-[11px] text-[#f0883e]">
          已截断（共 {totalLines.toLocaleString()} 行，仅显示前{" "}
          {shownLines.toLocaleString()} 行）
        </div>
      )}
    </div>
  );
}

export default CodeView;
