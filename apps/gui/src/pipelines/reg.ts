// ── Reg Pipeline (Operator system) ──
// All Tauri IO lives here. Renderer only consumes data.
// Uses operator_load_file + operator_tree_query (TreeAction).

import { invoke } from "@tauri-apps/api/core";
import type { RegNode } from "~/lib/generated/RegNode";
import type { RegValue } from "~/lib/generated/RegValue";

// ── Types ──

interface OperatorLoadResult {
  db_path: string;
  total_records: number;
  render: string;
  session_id: string;
  normalized_db_path?: string | null;
}

// ── Data loading ──

/**
 * Load a .reg file via the operator system and fetch the 2-level preview.
 * Session is idempotent: same file → same session_id.
 */
export async function loadRegOperator(
  reportRoot: string,
  path: string,
): Promise<{ sessionId: string; preview: RegNode }> {
  const result = await invoke<OperatorLoadResult>("operator_load_file", {
    path,
    reportRoot,
  });

  const preview = await invoke<RegNode>("operator_tree_query", {
    sessionId: result.session_id,
    action: { action: "resolve", node_path: "" },
  });

  return { sessionId: result.session_id, preview };
}

// ── Tree navigation ──

/**
 * Lazy-load direct children of a tree node.
 */
export async function queryRegChildren(
  sessionId: string,
  parentPath: string,
): Promise<RegNode[]> {
  return invoke<RegNode[]>("operator_tree_query", {
    sessionId,
    action: { action: "children", parent_path: parentPath },
  });
}

/**
 * Lazy-load values of a tree node.
 */
export async function queryRegValues(
  sessionId: string,
  nodePath: string,
): Promise<RegValue[]> {
  return invoke<RegValue[]>("operator_tree_query", {
    sessionId,
    action: { action: "values", node_path: nodePath },
  });
}

/**
 * Full-text search across all keys and values. Returns matching full paths.
 */
export async function searchReg(
  sessionId: string,
  query: string,
): Promise<string[]> {
  return invoke<string[]>("operator_tree_query", {
    sessionId,
    action: { action: "search", query },
  });
}

/**
 * Resolve a full registry path: validate it exists and return the target node.
 * Used for path-bar navigation.
 */
export async function resolveRegPath(
  sessionId: string,
  nodePath: string,
): Promise<RegNode> {
  return invoke<RegNode>("operator_tree_query", {
    sessionId,
    action: { action: "resolve", node_path: nodePath },
  });
}
