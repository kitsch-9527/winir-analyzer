// ── XML 重排缩进 ──
// raw_xml 常为单行或乱缩进；渲染与复制前按标签层级重排为 2 空格缩进。
// 只调整标签之间的空白，不改任何文本内容；解析容错——残缺输入原样返回。

type Chunk =
  | { kind: "comment"; text: string }
  | { kind: "cdata"; text: string }
  | { kind: "open"; text: string; name: string }
  | { kind: "self"; text: string; name: string }
  | { kind: "close"; text: string; name: string }
  | { kind: "text"; text: string };

/** 从 `<Name …>` / `</Name>` / `<Name …/>` 提取标签名；`<?xml … ?>` 等返回空。 */
function tagName(tag: string): string {
  const m = /^<\/?\s*([A-Za-z_][\w.:-]*)/.exec(tag);
  return m ? m[1] : "";
}

/** 引号感知地扫描出一个完整标签（属性值里可能出现 `>`）。未闭合返回 -1。 */
function scanTagEnd(src: string, lt: number): number {
  let i = lt + 1;
  let quote: string | null = null;
  while (i < src.length) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
    i++;
  }
  return -1;
}

function chunkify(src: string): Chunk[] {
  const chunks: Chunk[] = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      chunks.push({ kind: "text", text: src.slice(i) });
      break;
    }
    if (lt > i) chunks.push({ kind: "text", text: src.slice(i, lt) });
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      const stop = end === -1 ? src.length : end + 3;
      chunks.push({ kind: "comment", text: src.slice(lt, stop) });
      i = stop;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      const stop = end === -1 ? src.length : end + 3;
      chunks.push({ kind: "cdata", text: src.slice(lt, stop) });
      i = stop;
      continue;
    }
    const tagEnd = scanTagEnd(src, lt);
    if (tagEnd === -1) {
      chunks.push({ kind: "text", text: src.slice(lt) });
      break;
    }
    const tag = src.slice(lt, tagEnd);
    const name = tagName(tag);
    if (name === "") {
      // `<?xml … ?>` 等非常规节点：按独立文本行原样保留
      chunks.push({ kind: "text", text: tag });
    } else if (tag.startsWith("</")) {
      chunks.push({ kind: "close", text: tag, name });
    } else if (/\/>\s*$/.test(tag)) {
      chunks.push({ kind: "self", text: tag, name });
    } else {
      chunks.push({ kind: "open", text: tag, name });
    }
    i = tagEnd;
  }
  return chunks;
}

/** 短文本内联上限：超过则文本独立成行。 */
const INLINE_TEXT_MAX = 120;

/**
 * 按标签层级重排 XML 为 2 空格缩进。
 * - `<Tag>短文本</Tag>` 保持同行；空白文本节点丢弃；
 * - 注释内部空白折叠为单空格；CDATA 原样；
 * - 引号内的 `>` 不会截断标签；无标签/残缺输入原样返回（trim）。
 */
export function reindentXml(xml: string): string {
  const src = xml.trim();
  if (!src) return src;
  const chunks = chunkify(src);
  if (!chunks.some((c) => c.kind !== "text")) return src;

  const lines: string[] = [];
  let depth = 0;
  const pad = () => "  ".repeat(depth);

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    switch (c.kind) {
      case "comment":
        lines.push(pad() + c.text.replace(/\s+/g, " ").trim());
        break;
      case "cdata":
        lines.push(pad() + c.text.trim());
        break;
      case "text": {
        const t = c.text.trim();
        if (t) lines.push(pad() + t);
        break;
      }
      case "self":
        lines.push(pad() + c.text);
        break;
      case "open": {
        const t = chunks[i + 1];
        const close = chunks[i + 2];
        if (
          t &&
          t.kind === "text" &&
          t.text.trim() &&
          t.text.trim().length <= INLINE_TEXT_MAX &&
          close &&
          close.kind === "close" &&
          close.name === c.name
        ) {
          lines.push(`${pad()}${c.text}${t.text.trim()}${close.text}`);
          i += 2;
          break;
        }
        lines.push(pad() + c.text);
        depth++;
        break;
      }
      case "close":
        depth = Math.max(0, depth - 1);
        lines.push(pad() + c.text);
        break;
    }
  }
  return lines.join("\n");
}
