// ── Text Pipeline (Operator system) ──
// All Tauri IO lives here. Renderer only consumes data.
// Uses operator_load_file + operator_query + operator_meta + operator_search.

import { invoke } from "@tauri-apps/api/core";

// ── Types ──

interface OperatorLoadResult {
  db_path: string;
  total_records: number;
  render: string;
  session_id: string;
  normalized_db_path?: string | null;
}

interface OperatorQueryResult {
  columns: { name: string; col_type: string; label?: string | null }[];
  rows: unknown[][];
  total: number;
  offset: number;
  limit: number;
}

interface TextMetaResult {
  total_lines: number | bigint;
  total_bytes: number | bigint;
  encoding: string;
}

interface OperatorSearchMatch {
  line: number | bigint;
  col_start: number;
  col_end: number;
}

interface OperatorSearchResult {
  matches: OperatorSearchMatch[];
  total_matches: number | bigint;
}

// ── Data loading ──

/**
 * Load a text file via the operator system.
 * Returns session_id for subsequent queries (idempotent: same file → same session).
 *
 * `encoding` = 采集端在 report.json 的 `source.encoding` 里声明的字节编码
 * （EPI v2 §4.2）。**消费端 MUST 尊重 MUST NOT 猜测**——GBK 日志 / UTF-16 是现场常态；
 * 传 `undefined`/`null` = 该源未声明，后端按自身探测策略（向后兼容旧包）。
 */
export async function loadTextOperator(
  reportRoot: string,
  path: string,
  encoding?: string | null,
): Promise<{ sessionId: string; totalRecords: number }> {
  const result = await invoke<OperatorLoadResult>("operator_load_file", {
    path,
    reportRoot,
    ...(encoding ? { encoding } : {}),
  });

  return {
    sessionId: result.session_id,
    totalRecords: result.total_records,
  };
}

/**
 * Get metadata for a loaded text session.
 * Returns TextMeta-compatible shape with bigint fields.
 */
export async function getTextMeta(
  sessionId: string,
): Promise<{ total_lines: bigint; total_bytes: bigint; encoding: string; encoding_confidence: number; estimated_lines: boolean }> {
  const meta = await invoke<TextMetaResult | null>("operator_meta", {
    sessionId,
  });
  if (!meta) throw new Error("meta not supported");
  return {
    total_lines: BigInt(meta.total_lines),
    total_bytes: BigInt(meta.total_bytes),
    encoding: meta.encoding,
    encoding_confidence: 100,
    estimated_lines: true,
  };
}

/**
 * Load a page of text lines.
 */
export async function loadTextLines(
  sessionId: string,
  offset: number,
  limit: number,
): Promise<{ lines: string[]; totalLines: number; offset: number }> {
  const result = await invoke<OperatorQueryResult>("operator_query", {
    sessionId,
    params: { offset, limit, sort: null, filter: null, search: null },
  });

  const lines = result.rows.map((row) => {
    const v = row[0];
    return v === null || v === undefined ? "" : String(v);
  });

  return { lines, totalLines: result.total, offset };
}

/**
 * Search text via operator_search.
 * Returns matches with bigint line numbers (compatible with TextMatch).
 */
export async function searchText(
  sessionId: string,
  query: string,
  caseSensitive: boolean,
): Promise<{ matches: { line: bigint; col_start: number; col_end: number }[]; totalMatches: bigint }> {
  const result = await invoke<OperatorSearchResult | null>("operator_search", {
    sessionId,
    query,
    options: { case_sensitive: caseSensitive, encoding_override: null },
  });

  if (!result) throw new Error("search not supported");
  return {
    matches: result.matches.map((m) => ({
      line: BigInt(m.line),
      col_start: m.col_start,
      col_end: m.col_end,
    })),
    totalMatches: BigInt(result.total_matches),
  };
}

/**
 * Cancel an ongoing search.
 */
export async function cancelSearch(sessionId: string): Promise<void> {
  await invoke("operator_cancel_search", { sessionId });
}

