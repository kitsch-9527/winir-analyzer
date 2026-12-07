/**
 * PluginAPI interface definition.
 *
 * Canonical source for the plugin interface. The host app deleted its
 * duplicate copy; plugins and host share this module.
 * No direct Tauri invoke calls outside the standalone implementation.
 */

// ── Tauri command / event names (single source) ──

export const OPERATOR_COMMANDS = {
  loadFile: "operator_load_file",
  query: "operator_query",
} as const;

export const OPERATOR_EVENTS = {
  progress: "operator-progress",
} as const;

// ── Types ──

export interface LoadResult {
  dbPath: string;
  totalRecords: number;
  render: string;
  sessionId: string;
  normalizedDbPath?: string;
}

export interface QueryParams {
  offset?: number;
  limit?: number;
  sort?: { field: string; order: "asc" | "desc" };
  filter?: { field: string; op: string; value: unknown };
  search?: string;
}

export interface QueryResult {
  columns: ColumnDef[];
  rows: unknown[][];
  total: number;
  offset: number;
  limit: number;
}

export interface ColumnDef {
  name: string;
  col_type: "string" | "number" | "integer" | "boolean" | "datetime";
  label?: string;
}

export interface ProgressEvent {
  phase: "loading" | "parsing" | "importing" | "indexing" | "done";
  percent: number;
  message?: string;
}

export interface DialogOptions {
  title?: string;
  filters?: { name: string; extensions: string[] }[];
  multiple?: boolean;
  directory?: boolean;
}

export interface SaveDialogOptions {
  title?: string;
  filters?: { name: string; extensions: string[] }[];
  defaultPath?: string;
}

// ── PluginAPI interface ──

/**
 * PluginAPI: the only interface plugins use to interact with the backend.
 *
 * In plugin mode: injected by the host via window.__HOTECH_PLUGIN_API__
 * In standalone mode: created locally with direct Tauri invoke
 */
export interface PluginAPI {
  /**
   * Load a file using the Operator system.
   *
   * @param path - Absolute path to the file
   * @param reportRoot - Report root directory
   * @returns LoadResult with sessionId for subsequent queries
   */
  loadFile(path: string, reportRoot: string): Promise<LoadResult>;

  /**
   * Query loaded data (paginated).
   *
   * @param sessionId - Session ID from loadFile
   * @param params - Query parameters
   * @returns QueryResult with columns and rows
   */
  query(sessionId: string, params: QueryParams): Promise<QueryResult>;

  /**
   * Subscribe to progress events.
   * @returns Unsubscribe function
   */
  onProgress(callback: (event: ProgressEvent) => void): () => void;

  /**
   * Show file open dialog.
   */
  showDialog(options?: DialogOptions): Promise<string | null>;

  /**
   * Show file save dialog.
   */
  showSaveDialog(options?: SaveDialogOptions): Promise<string | null>;

  /**
   * Current run mode.
   */
  readonly mode: "plugin" | "standalone";
}

declare global {
  interface Window {
    __HOTECH_PLUGIN_API__?: PluginAPI;
  }
}
