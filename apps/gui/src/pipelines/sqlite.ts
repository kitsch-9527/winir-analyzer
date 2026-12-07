// ── SQLite 数据库浏览器 — Tauri invoke 包装层 ──
// 返回类型一律走 ts-rs 生成的 lib/generated（C6 唯一事实源），不手写镜像。
// C4 compliant: all Tauri IO lives in pipeline layer.

import type { SqliteTableInfo } from "~/lib/generated/SqliteTableInfo";
import type { SqliteQueryResult } from "~/lib/generated/SqliteQueryResult";
import type { SqliteDbInfo } from "~/lib/generated/SqliteDbInfo";
import type { SqliteColumnStat } from "~/lib/generated/SqliteColumnStat";
import type { SqliteSort } from "~/lib/generated/SqliteSort";
import type { SqliteFilter } from "~/lib/generated/SqliteFilter";

// 生成的 SqliteSort / SqliteFilter 经此再导出（消费方从 pipelines 导入的既有接缝不变）
export type { SqliteSort } from "~/lib/generated/SqliteSort";
export type { SqliteFilter } from "~/lib/generated/SqliteFilter";

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * invoke 的加载器。**必须缓存。**
 *
 * 一次加载里 `load_sqlite_db_info` 与 `load_sqlite_db` 会**并发**触发动态 import；
 * 不缓存时两处并发 import 同一模块会有一处解析成 undefined，表现为
 * 「Cannot read properties of undefined (reading 'invoke')」——测试环境必现。
 * 缓存后整进程只 import 一次。
 */
let invokeNamespace: Promise<{ invoke: InvokeFn }> | null = null;

function loadInvoke(): Promise<{ invoke: InvokeFn }> {
  if (!invokeNamespace) {
    invokeNamespace = import("@tauri-apps/api/core") as Promise<{ invoke: InvokeFn }>;
  }
  return invokeNamespace;
}

async function tryInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    const { invoke } = await loadInvoke();
    return (await invoke(cmd, args)) as T;
  } catch (err) {
    // 不吞真实错误：Rust 侧失败（如非 SQLite 文件）必须透传给 UI，避免误导为“环境问题”。
    const real = err instanceof Error ? err.message : String(err);
    throw new Error("SQLite 操作失败: " + real, { cause: err });
  }
}

export function loadSqliteDb(dbPath: string): Promise<SqliteTableInfo[]> {
  return tryInvoke<SqliteTableInfo[]>("load_sqlite_db", { dbPath });
}

/** 库级元数据（设计稿 D7）：全部 O(1) 的 PRAGMA，随表列表一起取。 */
export function loadSqliteDbInfo(dbPath: string): Promise<SqliteDbInfo> {
  return tryInvoke<SqliteDbInfo>("load_sqlite_db_info", { dbPath });
}

/** 列级存储类别直方图。按需调用：每表一次全表扫描（展开表时才查）。 */
export function loadSqliteColumnStats(
  dbPath: string,
  tableName: string,
): Promise<SqliteColumnStat[]> {
  return tryInvoke<SqliteColumnStat[]>("load_sqlite_column_stats", { dbPath, tableName });
}

export function querySqliteTable(
  dbPath: string,
  tableName: string,
  offset: number,
  limit: number,
): Promise<SqliteQueryResult> {
  return tryInvoke<SqliteQueryResult>("query_sqlite_table", { dbPath, tableName, offset, limit });
}

export function executeSqliteQuery(dbPath: string, sql: string): Promise<SqliteQueryResult> {
  return tryInvoke<SqliteQueryResult>("execute_sqlite_query", { dbPath, sql });
}

export function querySqliteTablePaginated(
  dbPath: string,
  tableName: string,
  offset: number,
  limit: number,
  sorts: SqliteSort[],
  filters: SqliteFilter[],
  globalSearch?: string,
): Promise<SqliteQueryResult> {
  return tryInvoke<SqliteQueryResult>("query_sqlite_table_paginated", {
    dbPath,
    tableName,
    offset,
    limit,
    sorts,
    filters,
    globalSearch: globalSearch || null,
  });
}
