// ── JSON 语法高亮组件 ──
// 支持叠加搜索高亮

import { useMemo } from "react";
import Prism from "prismjs";
import "prismjs/components/prism-json";
import "prismjs/themes/prism-tomorrow.css";

function highlightSearchInHtml(html: string, search: string): string {
  if (!search) return html;
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");

  // 在 Prism HTML 的文本内容（标签之间）中查找并标记搜索词
  return html.replace(/>([^<]+)</g, (_match, text: string) => {
    const highlighted = text.replace(
      regex,
      '<mark class="bg-yellow-200 dark:bg-yellow-800 text-foreground rounded-sm px-0.5">$1</mark>',
    );
    return ">" + highlighted + "<";
  });
}

export function JsonHighlight({
  code,
  search = "",
}: {
  code: string;
  search?: string;
}) {
  const html = useMemo(() => {
    try {
      const prismHtml = Prism.highlight(code, Prism.languages.json, "json");
      return search ? highlightSearchInHtml(prismHtml, search) : prismHtml;
    } catch {
      const prismHtml = Prism.highlight(code, Prism.languages.javascript, "js");
      return search ? highlightSearchInHtml(prismHtml, search) : prismHtml;
    }
  }, [code, search]);

  return (
    <pre
      className="overflow-auto rounded bg-transparent p-0 text-sm leading-relaxed"
      style={{ margin: 0, background: "transparent" }}
    >
      <code
        className="language-json"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </pre>
  );
}
