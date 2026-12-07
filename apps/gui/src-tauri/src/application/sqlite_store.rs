use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::domain::sqlite_value::{decode_cell, RawValue, SqliteCell};

// ── Types ──

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteSort {
    pub column: String,
    pub direction: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteFilter {
    pub column: String,
    pub operator: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteColumnInfo {
    pub name: String,
    pub col_type: String,
    pub not_null: bool,
    pub pk: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteTableInfo {
    pub name: String,
    pub columns: Vec<SqliteColumnInfo>,
    pub row_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteQueryResult {
    pub columns: Vec<String>,
    pub column_types: Vec<String>,
    pub rows: Vec<Vec<SqliteCell>>,
    pub total: i64,
}

// ── Commands ──

/// `rusqlite::types::Value` → 域内 `RawValue`。
///
/// **这是本次修复的关键边界。** 旧实现在这里用 `String::from_utf8` 决定 BLOB 的去向，
/// 而 `01 00 00 00`（u32 = 1）恰好是合法 UTF-8，于是 274 行里 238 个 u32 全被解成隐形控制字符。
/// 现在字节**原样**交给 `domain::sqlite_value::decode_cell` 判定
/// （理由与三个反证行见 `docs/adr/0005`）。
fn to_raw_value(v: rusqlite::types::Value) -> RawValue {
    match v {
        rusqlite::types::Value::Null => RawValue::Null,
        rusqlite::types::Value::Integer(i) => RawValue::Integer(i),
        rusqlite::types::Value::Real(f) => RawValue::Real(f),
        rusqlite::types::Value::Text(s) => RawValue::Text(s),
        rusqlite::types::Value::Blob(b) => RawValue::Blob(b),
    }
}

/// 取一行里的第 i 列并解码成单元格；取列失败退化为空值（与旧行为一致）。
fn cell_at(row: &rusqlite::Row<'_>, i: usize) -> SqliteCell {
    match row.get::<_, rusqlite::types::Value>(i) {
        Ok(v) => decode_cell(&to_raw_value(v)),
        Err(_) => decode_cell(&RawValue::Null),
    }
}

#[tauri::command]
pub fn load_sqlite_db(db_path: String) -> Result<Vec<SqliteTableInfo>, String> {
    let conn = rusqlite::Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("打开数据库失败: {}", e))?;

    // Get table names (skip sqlite_* internal tables)
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(|e| format!("查询表列表失败: {}", e))?;

    let table_names: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| format!("读取表名失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let mut tables = Vec::with_capacity(table_names.len());

    for name in table_names {
        // Get column info via PRAGMA
        let mut col_stmt = conn
            .prepare(&format!("PRAGMA table_info({})", name))
            .map_err(|e| format!("获取列信息失败: {}", e))?;

        let columns: Vec<SqliteColumnInfo> = col_stmt
            .query_map([], |row| {
                Ok(SqliteColumnInfo {
                    name: row.get(1)?,
                    col_type: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    not_null: row.get::<_, bool>(3)?,
                    pk: row.get::<_, bool>(5)?,
                })
            })
            .map_err(|e| format!("读取列信息失败: {}", e))?
            .filter_map(|r| r.ok())
            .collect();

        // Get row count
        let row_count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {}", name), [], |row| row.get(0))
            .unwrap_or(0);

        tables.push(SqliteTableInfo {
            name,
            columns,
            row_count,
        });
    }

    Ok(tables)
}

#[tauri::command]
pub fn query_sqlite_table(
    db_path: String,
    table_name: String,
    offset: i64,
    limit: i64,
) -> Result<SqliteQueryResult, String> {
    let conn = rusqlite::Connection::open(&db_path)
        .map_err(|e| format!("打开数据库失败: {}", e))?;

    // Get total row count
    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {}", table_name),
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("统计行数失败: {}", e))?;

    // Get column info from PRAGMA (collect into Vec once)
    #[derive(Debug)]
    struct ColInfo {
        name: String,
        col_type: String,
    }

    let mut col_stmt = conn
        .prepare(&format!("PRAGMA table_info({})", table_name))
        .map_err(|e| format!("获取列信息失败: {}", e))?;

    let col_infos: Vec<ColInfo> = col_stmt
        .query_map([], |row| {
            Ok(ColInfo {
                name: row.get(1)?,
                col_type: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            })
        })
        .map_err(|e| format!("读取列信息失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let columns: Vec<String> = col_infos.iter().map(|c| c.name.clone()).collect();
    let column_types: Vec<String> = col_infos.iter().map(|c| c.col_type.clone()).collect();
    let col_count = columns.len();

    // Query data
    let clamped_limit = limit.clamp(1, 500);
    let sql = format!(
        "SELECT * FROM {} LIMIT {} OFFSET {}",
        table_name, clamped_limit, offset
    );

    let mut data_stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("查询数据失败: {}", e))?;

    let rows: Vec<Vec<SqliteCell>> = data_stmt
        .query_map([], |row| {
            let mut vals = Vec::with_capacity(col_count);
            for i in 0..col_count {
                vals.push(cell_at(row, i));
            }
            Ok(vals)
        })
        .map_err(|e| format!("读取数据失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(SqliteQueryResult {
        columns,
        column_types,
        rows,
        total,
    })
}

#[tauri::command]
pub fn execute_sqlite_query(db_path: String, sql: String) -> Result<SqliteQueryResult, String> {
    let conn = rusqlite::Connection::open(&db_path)
        .map_err(|e| format!("打开数据库失败: {}", e))?;

    // Try SELECT first
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("SQL 语法错误: {}", e))?;

    let col_count = stmt.column_count();
    let columns: Vec<String> = (0..col_count)
        .map(|i| stmt.column_name(i).unwrap_or("?").to_string())
        .collect();

    // We can't easily get column types from a prepared statement in rusqlite,
    // so we just use empty strings
    let column_types: Vec<String> = (0..col_count).map(|_| String::new()).collect();

    let rows: Vec<Vec<SqliteCell>> = stmt
        .query_map([], |row| {
            let mut vals = Vec::with_capacity(col_count);
            for i in 0..col_count {
                vals.push(cell_at(row, i));
            }
            Ok(vals)
        })
        .map_err(|e| format!("执行查询失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let total = rows.len() as i64;

    Ok(SqliteQueryResult {
        columns,
        column_types,
        rows,
        total,
    })
}

// ── Paginated query (服务端排序/筛选/增量加载) ──

fn build_filter_clause(
    column: &str,
    operator: &str,
    value: &str,
    params: &mut Vec<String>,
) -> Result<String, String> {
    match operator {
        "contains" => {
            params.push(format!("%{}%", value));
            Ok(format!(r#""{}" LIKE ?"#, column))
        }
        "equals" => {
            params.push(value.to_string());
            Ok(format!(r#""{}" = ?"#, column))
        }
        "starts_with" => {
            params.push(format!("{}%", value));
            Ok(format!(r#""{}" LIKE ?"#, column))
        }
        "gt" => {
            params.push(value.to_string());
            Ok(format!(r#""{}" > ?"#, column))
        }
        "gte" => {
            params.push(value.to_string());
            Ok(format!(r#""{}" >= ?"#, column))
        }
        "lt" => {
            params.push(value.to_string());
            Ok(format!(r#""{}" < ?"#, column))
        }
        "lte" => {
            params.push(value.to_string());
            Ok(format!(r#""{}" <= ?"#, column))
        }
        _ => Err(format!("不支持的筛选操作符: {}", operator)),
    }
}

fn get_valid_columns(conn: &rusqlite::Connection, table_name: &str) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA table_info({})", table_name);
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("获取列信息失败: {}", e))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("读取列信息失败: {}", e))?;
    let mut cols = Vec::new();
    for row in rows {
        cols.push(row.map_err(|e| format!("读取列信息失败: {}", e))?);
    }
    Ok(cols)
}

#[tauri::command]
pub fn query_sqlite_table_paginated(
    db_path: String,
    table_name: String,
    offset: i64,
    limit: i64,
    sorts: Vec<SqliteSort>,
    filters: Vec<SqliteFilter>,
    global_search: Option<String>,
) -> Result<SqliteQueryResult, String> {
    let conn = rusqlite::Connection::open(&db_path)
        .map_err(|e| format!("打开数据库失败: {}", e))?;

    let valid_columns = get_valid_columns(&conn, &table_name)?;

    // Validate sort columns
    for sort in &sorts {
        if !valid_columns.contains(&sort.column) {
            return Err(format!("排序列不存在: {}", sort.column));
        }
        match sort.direction.to_lowercase().as_str() {
            "asc" | "desc" => {}
            _ => return Err(format!("不支持的排序方向: {}", sort.direction)),
        }
    }

    // Validate filter columns
    for filter in &filters {
        if !valid_columns.contains(&filter.column) {
            return Err(format!("筛选列不存在: {}", filter.column));
        }
    }

    let col_infos = {
        let sql = format!("PRAGMA table_info({})", table_name);
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("获取列信息失败: {}", e))?;
        #[derive(Debug)]
        struct ColInfo { name: String, col_type: String }
        let rows = stmt
            .query_map([], |row| {
                Ok(ColInfo {
                    name: row.get(1)?,
                    col_type: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                })
            })
            .map_err(|e| format!("读取列信息失败: {}", e))?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row.map_err(|e| format!("读取列信息失败: {}", e))?);
        }
        result
    };

    let columns: Vec<String> = col_infos.iter().map(|c| c.name.clone()).collect();
    let column_types: Vec<String> = col_infos.iter().map(|c| c.col_type.clone()).collect();

    // Build WHERE clause
    let mut where_parts: Vec<String> = Vec::new();
    let mut params: Vec<String> = Vec::new();

    for filter in &filters {
        let clause = build_filter_clause(&filter.column, &filter.operator, &filter.value, &mut params)?;
        where_parts.push(clause);
    }

    // Global search: OR across all text columns
    if let Some(ref search) = global_search {
        if !search.is_empty() {
            let or_clauses: Vec<String> = valid_columns
                .iter()
                .map(|col| format!(r#""{}" LIKE ?"#, col))
                .collect();
            if !or_clauses.is_empty() {
                where_parts.push(format!("({})", or_clauses.join(" OR ")));
                for _ in &valid_columns {
                    params.push(format!("%{}%", search));
                }
            }
        }
    }

    let where_clause = if where_parts.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_parts.join(" AND "))
    };

    // Build ORDER BY
    let order_clause = if sorts.is_empty() {
        String::new()
    } else {
        let order_parts: Vec<String> = sorts
            .iter()
            .map(|s| format!(r#""{}" {}"#, s.column, s.direction.to_uppercase()))
            .collect();
        format!("ORDER BY {}", order_parts.join(", "))
    };

    // Clamp limit for safety
    let safe_limit = limit.clamp(1, 100_000);

    // Data query
    let data_sql = format!(
        "SELECT * FROM {} {} {} LIMIT {} OFFSET {}",
        table_name, where_clause, order_clause, safe_limit, offset
    );

    let mut data_stmt = conn.prepare(&data_sql).map_err(|e| format!("查询数据失败: {}", e))?;

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p as &dyn rusqlite::types::ToSql).collect();

    let rows: Vec<Vec<SqliteCell>> = data_stmt
        .query_map(rusqlite::params_from_iter(param_refs.iter()), |row| {
            let mut vals = Vec::with_capacity(columns.len());
            for i in 0..columns.len() {
                vals.push(cell_at(row, i));
            }
            Ok(vals)
        })
        .map_err(|e| format!("读取数据失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    // Filtered total count
    let count_sql = format!("SELECT COUNT(*) FROM {} {}", table_name, where_clause);
    let mut count_stmt = conn.prepare(&count_sql).map_err(|e| format!("统计行数失败: {}", e))?;
    let total: i64 = count_stmt
        .query_row(rusqlite::params_from_iter(param_refs.iter()), |row| row.get(0))
        .map_err(|e| format!("统计行数失败: {}", e))?;

    Ok(SqliteQueryResult {
        columns,
        column_types,
        rows,
        total,
    })
}

// ── Tests ──

// ── 库级元数据（设计稿 D7）──
//
// 全部是 **O(1)** 读文件头/计数器的 PRAGMA。
// 有意**不含** `integrity_check`：它是全库扫描（GB 级库上分钟起），
// 且回答的是「库坏没坏」而非「值怎么解码」——见设计稿 §7。

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteDbInfo {
    pub encoding: String,
    pub page_size: i64,
    pub page_count: i64,
    /// > 0 表示磁盘上可能有已删除记录的残留（火绒样本 = 1，对应其 §9「已删除痕迹」）
    pub freelist_count: i64,
    pub journal_mode: String,
    pub user_version: i64,
    pub application_id: i64,
}

/// 单列的**存储类别直方图**（值级 `typeof()`）。零计数的类别不返回。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteColumnStat {
    pub column: String,
    pub counts: Vec<(String, i64)>,
}

fn pragma_i64(conn: &rusqlite::Connection, pragma: &str) -> i64 {
    conn.query_row(&format!("PRAGMA {}", pragma), [], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
}

#[tauri::command]
pub fn load_sqlite_db_info(db_path: String) -> Result<SqliteDbInfo, String> {
    let conn =
        rusqlite::Connection::open(&db_path).map_err(|e| format!("打开数据库失败: {}", e))?;

    let encoding: String = conn
        .query_row("PRAGMA encoding", [], |r| r.get::<_, String>(0))
        .unwrap_or_else(|_| "UTF-8".to_string());
    let journal_mode: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
        .unwrap_or_default();

    Ok(SqliteDbInfo {
        encoding,
        page_size: pragma_i64(&conn, "page_size"),
        page_count: pragma_i64(&conn, "page_count"),
        freelist_count: pragma_i64(&conn, "freelist_count"),
        journal_mode,
        user_version: pragma_i64(&conn, "user_version"),
        application_id: pragma_i64(&conn, "application_id"),
    })
}

/// 列级存储类别直方图。**按需调用**：每表一次全表扫描（压成单条多聚合查询）。
///
/// 这是唯一能把「SQLite 动态类型」在 UI 上讲清楚的地方：
/// 一列全是 blob 说明是产品私有序列化；**混合列才是最该被注意的信号**。
#[tauri::command]
pub fn load_sqlite_column_stats(
    db_path: String,
    table_name: String,
) -> Result<Vec<SqliteColumnStat>, String> {
    const CLASSES: [&str; 5] = ["null", "integer", "real", "text", "blob"];

    let conn =
        rusqlite::Connection::open(&db_path).map_err(|e| format!("打开数据库失败: {}", e))?;
    let columns = get_valid_columns(&conn, &table_name)?;
    if columns.is_empty() {
        return Ok(Vec::new());
    }

    let exprs: Vec<String> = columns
        .iter()
        .flat_map(|c| {
            CLASSES
                .iter()
                .map(move |k| format!(r#"SUM(typeof("{}") = '{}')"#, c, k))
        })
        .collect();

    let sql = format!("SELECT {} FROM {}", exprs.join(", "), table_name);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("统计列类型失败: {}", e))?;

    let values: Vec<i64> = stmt
        .query_row([], |row| {
            let mut v = Vec::with_capacity(exprs.len());
            for i in 0..exprs.len() {
                v.push(row.get::<_, Option<i64>>(i)?.unwrap_or(0));
            }
            Ok(v)
        })
        .map_err(|e| format!("统计列类型失败: {}", e))?;

    Ok(columns
        .into_iter()
        .enumerate()
        .map(|(i, column)| SqliteColumnStat {
            column,
            counts: CLASSES
                .iter()
                .enumerate()
                .map(|(k, name)| (name.to_string(), values[i * CLASSES.len() + k]))
                .filter(|(_, n)| *n > 0)
                .collect(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试辅助：一行的各列 display（SqliteCell → 字符串）。
    fn displays_of(row: &[SqliteCell]) -> Vec<&str> {
        row.iter().map(|c| c.display.as_str()).collect()
    }

    /// **本机手动验收**：对真实火绒 `config.db` 复算 `HipsConfig-format-reference.md` §10.3 的分布。
    ///
    /// 默认忽略：CI 没有这个样本，且它不入库（见 `tests/fixtures/README.md`）。
    ///   $env:SQLITE_ACCEPTANCE_DB = "F:\tmp\config.db"
    ///   cargo test --lib manual_acceptance_huorong_config_db -- --ignored --nocapture
    #[test]
    #[ignore = "需要本机火绒 config.db 样本（不入库）"]
    fn manual_acceptance_huorong_config_db() {
        let path = std::env::var("SQLITE_ACCEPTANCE_DB")
            .unwrap_or_else(|_| r"F:\tmp\config.db".to_string());
        if !std::path::Path::new(&path).exists() {
            eprintln!("跳过：样本不存在 {path}");
            return;
        }

        let conn = rusqlite::Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("打开样本失败");

        let mut stmt = conn.prepare("SELECT data FROM UserConfig").unwrap();
        let mut forms: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
        let mut hints: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
        let mut total = 0usize;
        let rows = stmt.query_map([], |r| r.get::<_, Vec<u8>>(0)).unwrap();
        for row in rows {
            let cell = decode_cell(&RawValue::Blob(row.unwrap()));
            *forms.entry(cell.form.clone()).or_default() += 1;
            for h in cell.hints {
                *hints.entry(h).or_default() += 1;
            }
            total += 1;
        }

        eprintln!("form 分布  = {forms:?}");
        eprintln!("hints 分布 = {hints:?}");
        assert_eq!(total, 274, "行数");
        assert_eq!(forms.get("u32").copied().unwrap_or(0), 239, "238 普适 + 1 unix 秒");
        assert_eq!(forms.get("u64").copied().unwrap_or(0), 8, "4 普适 + 3 unix 秒 + 1 FILETIME");
        assert_eq!(forms.get("empty").copied().unwrap_or(0), 12);
        assert_eq!(forms.get("json").copied().unwrap_or(0), 9);
        assert_eq!(forms.get("nul-text").copied().unwrap_or(0), 6);
        assert_eq!(forms.get("hexdump").copied().unwrap_or(0), 0, "§5 形态 6 = 0");
        assert_eq!(hints.get("unix-seconds").copied().unwrap_or(0), 4, "3 个 u64 + 1 个 u32");
        assert_eq!(hints.get("filetime").copied().unwrap_or(0), 1);
    }

    fn temp_db(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sqlite_test_{}_{}", name, ts));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("test.db");
        (dir, db_path)
    }

    #[test]
    fn test_load_sqlite_db_lists_tables() {
        let (dir, db_path) = temp_db("list_tables");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE events (id INTEGER PRIMARY KEY, ts INTEGER, type TEXT);
             INSERT INTO users VALUES (1, 'alice');
             INSERT INTO users VALUES (2, 'bob');",
        )
        .unwrap();
        drop(conn);

        let tables = load_sqlite_db(db_path.to_string_lossy().to_string()).unwrap();
        assert_eq!(tables.len(), 2);

        let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
        assert!(names.contains(&"users"));
        assert!(names.contains(&"events"));

        // Check users table columns
        let users = tables.iter().find(|t| t.name == "users").unwrap();
        assert_eq!(users.columns.len(), 2);
        assert_eq!(users.columns[0].name, "id");
        assert!(users.columns[0].pk);
        assert_eq!(users.columns[1].name, "name");
        assert!(users.columns[1].not_null);

        // Check row count
        assert_eq!(users.row_count, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_sqlite_table_pagination() {
        let (dir, db_path) = temp_db("pagination");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);
             INSERT INTO items VALUES (1, 'a');
             INSERT INTO items VALUES (2, 'b');
             INSERT INTO items VALUES (3, 'c');
             INSERT INTO items VALUES (4, 'd');
             INSERT INTO items VALUES (5, 'e');",
        )
        .unwrap();
        drop(conn);

        let result =
            query_sqlite_table(db_path.to_string_lossy().to_string(), "items".into(), 0, 3)
                .unwrap();

        assert_eq!(result.columns, vec!["id", "val"]);
        assert_eq!(result.total, 5);
        assert_eq!(result.rows.len(), 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_execute_sqlite_query_custom_sql() {
        let (dir, db_path) = temp_db("custom_sql");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (x INTEGER, y TEXT);
             INSERT INTO t VALUES (10, 'hello');
             INSERT INTO t VALUES (20, 'world');",
        )
        .unwrap();
        drop(conn);

        let result = execute_sqlite_query(
            db_path.to_string_lossy().to_string(),
            "SELECT y, x FROM t WHERE x > 10".into(),
        )
        .unwrap();

        assert_eq!(result.columns, vec!["y", "x"]);
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0][0].display, "world");
        assert_eq!(result.rows[0][1].display, "20");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_sqlite_db_ignores_in_memory_only_and_returns_only_user_tables() {
        let (dir, db_path) = temp_db("user_tables");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE my_table (id INTEGER);
             CREATE TABLE another_table (val TEXT);",
        )
        .unwrap();
        drop(conn);

        let tables = load_sqlite_db(db_path.to_string_lossy().to_string()).unwrap();
        // Both user-created tables should be listed (no internal tables leaked)
        assert_eq!(tables.len(), 2);
        let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
        assert!(names.contains(&"my_table"));
        assert!(names.contains(&"another_table"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_sqlite_table_limit_clamping() {
        let (dir, db_path) = temp_db("limit_clamp");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER);
             INSERT INTO t VALUES (1);",
        )
        .unwrap();
        drop(conn);

        // limit=0 should be clamped to 1
        let result = query_sqlite_table(db_path.to_string_lossy().to_string(), "t".into(), 0, 0)
            .unwrap();
        assert_eq!(result.rows.len(), 1);

        // limit=1000 should be clamped to 500
        let result =
            query_sqlite_table(db_path.to_string_lossy().to_string(), "t".into(), 0, 1000)
                .unwrap();
        assert_eq!(result.rows.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_sqlite_db_returns_error_for_nonexistent_path() {
        let (dir, missing) = temp_db("missing");
        let result = load_sqlite_db(missing.to_string_lossy().into_owned());
        assert!(!missing.exists());
        std::fs::remove_dir(dir).unwrap();
        assert!(result.is_err());
    }

    #[test]
    fn test_execute_sqlite_query_empty_result() {
        let (dir, db_path) = temp_db("empty_result");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER);
             INSERT INTO t VALUES (1);",
        )
        .unwrap();
        drop(conn);

        let result = execute_sqlite_query(
            db_path.to_string_lossy().to_string(),
            "SELECT * FROM t WHERE id = 999".into(),
        )
        .unwrap();

        assert_eq!(result.rows.len(), 0);
        assert_eq!(result.total, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_blob_plain_utf8_becomes_text() {
        // 无 NUL 结尾但全部可打印 → 文本（兼容旧行为；config.db 之外也成立）
        let raw = to_raw_value(rusqlite::types::Value::Blob(b"hello world".to_vec()));
        let cell = decode_cell(&raw);
        assert_eq!(cell.storage, "blob");
        assert_eq!(cell.form, "text");
        assert_eq!(cell.display, "hello world");
    }

    #[test]
    fn test_blob_binary_hexdumps_and_keeps_raw_bytes() {
        let raw = to_raw_value(rusqlite::types::Value::Blob(vec![0x00, 0x01, 0x02, 0xFF, 0xFE]));
        let cell = decode_cell(&raw);
        assert_eq!(cell.form, "hexdump");
        assert_eq!(cell.display, "二进制 (5 字节)");
        // 原始字节永远可回看（ADR-0005 承重结构 #1）
        assert_eq!(cell.raw_hex.as_deref(), Some("00 01 02 ff fe"));
    }

    #[test]
    fn test_sqlite_query_returns_blob_as_decoded_string() {
        let (dir, db_path) = temp_db("blob_test");

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER, data BLOB);
             INSERT INTO t VALUES (1, x'68656c6c6f'); -- 'hello' as hex",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            100,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0][0].display, "1");
        // BLOB 'hello' should be decoded as UTF-8 text
        assert_eq!(result.rows[0][1].display, "hello");

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Paginated query tests ──

    #[test]
    fn test_paginated_basic_pagination() {
        let (dir, db_path) = temp_db("paginated_basic");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);
             INSERT INTO items VALUES (1, 'a');
             INSERT INTO items VALUES (2, 'b');
             INSERT INTO items VALUES (3, 'c');
             INSERT INTO items VALUES (4, 'd');
             INSERT INTO items VALUES (5, 'e');",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "items".into(),
            0,       // offset
            3,       // limit
            vec![],  // sorts
            vec![],  // filters
            None,    // global_search
        )
        .unwrap();

        assert_eq!(result.columns, vec!["id", "val"]);
        assert_eq!(result.total, 5);
        assert_eq!(result.rows.len(), 3);
        assert_eq!(displays_of(&result.rows[0]), vec!["1", "a"]);
        assert_eq!(displays_of(&result.rows[1]), vec!["2", "b"]);
        assert_eq!(displays_of(&result.rows[2]), vec!["3", "c"]);

        // Second page (offset=3, limit=3)
        let result2 = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "items".into(),
            3,
            3,
            vec![],
            vec![],
            None,
        )
        .unwrap();

        assert_eq!(result2.rows.len(), 2);
        assert_eq!(displays_of(&result2.rows[0]), vec!["4", "d"]);
        assert_eq!(displays_of(&result2.rows[1]), vec!["5", "e"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_sort() {
        let (dir, db_path) = temp_db("paginated_sort");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);
             INSERT INTO items VALUES (1, 'c');
             INSERT INTO items VALUES (2, 'a');
             INSERT INTO items VALUES (3, 'b');",
        )
        .unwrap();
        drop(conn);

        // ASC
        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "items".into(),
            0,
            10,
            vec![SqliteSort { column: "val".into(), direction: "asc".into() }],
            vec![],
            None,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 3);
        assert_eq!(result.rows[0][1].display, "a");
        assert_eq!(result.rows[1][1].display, "b");
        assert_eq!(result.rows[2][1].display, "c");

        // DESC
        let result2 = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "items".into(),
            0,
            10,
            vec![SqliteSort { column: "val".into(), direction: "desc".into() }],
            vec![],
            None,
        )
        .unwrap();

        assert_eq!(result2.rows[0][1].display, "c");
        assert_eq!(result2.rows[1][1].display, "b");
        assert_eq!(result2.rows[2][1].display, "a");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_filter_equals() {
        let (dir, db_path) = temp_db("paginated_filter_eq");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT, category TEXT);
             INSERT INTO items VALUES (1, 'a', 'x');
             INSERT INTO items VALUES (2, 'b', 'x');
             INSERT INTO items VALUES (3, 'c', 'y');",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "items".into(),
            0,
            10,
            vec![],
            vec![SqliteFilter { column: "category".into(), operator: "equals".into(), value: "x".into() }],
            None,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.total, 2);
        assert_eq!(result.rows[0][1].display, "a");
        assert_eq!(result.rows[1][1].display, "b");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_filter_contains() {
        let (dir, db_path) = temp_db("paginated_filter_contains");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER, name TEXT);
             INSERT INTO t VALUES (1, 'hello world');
             INSERT INTO t VALUES (2, 'goodbye world');
             INSERT INTO t VALUES (3, 'foo bar');",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            10,
            vec![],
            vec![SqliteFilter { column: "name".into(), operator: "contains".into(), value: "world".into() }],
            None,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.rows[0][0].display, "1");
        assert_eq!(result.rows[1][0].display, "2");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_filter_numeric() {
        let (dir, db_path) = temp_db("paginated_filter_num");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, score INTEGER);
             INSERT INTO t VALUES (1, 10);
             INSERT INTO t VALUES (2, 50);
             INSERT INTO t VALUES (3, 100);",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            10,
            vec![],
            vec![SqliteFilter { column: "score".into(), operator: "gt".into(), value: "30".into() }],
            None,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.rows[0][0].display, "2");
        assert_eq!(result.rows[1][0].display, "3");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_multi_filter_and_sort() {
        let (dir, db_path) = temp_db("paginated_multi");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, age INTEGER);
             INSERT INTO t VALUES (1, 'alice', 30);
             INSERT INTO t VALUES (2, 'bob', 25);
             INSERT INTO t VALUES (3, 'alex', 35);
             INSERT INTO t VALUES (4, 'beth', 28);",
        )
        .unwrap();
        drop(conn);

        // name contains 'al' AND age >= 30, sorted by age desc
        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            10,
            vec![SqliteSort { column: "age".into(), direction: "desc".into() }],
            vec![
                SqliteFilter { column: "name".into(), operator: "contains".into(), value: "al".into() },
                SqliteFilter { column: "age".into(), operator: "gte".into(), value: "30".into() },
            ],
            None,
        )
        .unwrap();

        // Only alice(30) and alex(35)
        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.total, 2);
        // desc: alex(35) first, then alice(30)
        assert_eq!(result.rows[0][0].display, "3");
        assert_eq!(result.rows[1][0].display, "1");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_global_search() {
        let (dir, db_path) = temp_db("paginated_global");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b TEXT);
             INSERT INTO t VALUES (1, 'apple', 'banana');
             INSERT INTO t VALUES (2, 'orange', 'apple');
             INSERT INTO t VALUES (3, 'grape', 'kiwi');",
        )
        .unwrap();
        drop(conn);

        // Global search 'apple' should match rows 1 (col a) and 2 (col b)
        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            10,
            vec![],
            vec![],
            Some("apple".into()),
        )
        .unwrap();

        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.total, 2);
        let ids: Vec<&str> = result.rows.iter().map(|r| r[0].display.as_str()).collect();
        assert!(ids.contains(&"1"), "row 1 matches via column a");
        assert!(ids.contains(&"2"), "row 2 matches via column b");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_filtered_total_count() {
        let (dir, db_path) = temp_db("paginated_filtered_total");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT);
             INSERT INTO t VALUES (1, 'a');
             INSERT INTO t VALUES (2, 'b');
             INSERT INTO t VALUES (3, 'c');
             INSERT INTO t VALUES (4, 'd');
             INSERT INTO t VALUES (5, 'e');",
        )
        .unwrap();
        drop(conn);

        // Page 1 (3 rows) with filter val >= 'b'
        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            3,
            vec![SqliteSort { column: "id".into(), direction: "asc".into() }],
            vec![SqliteFilter { column: "val".into(), operator: "gte".into(), value: "b".into() }],
            None,
        )
        .unwrap();

        assert_eq!(result.rows.len(), 3);
        assert_eq!(result.total, 4); // b,c,d,e → 4 total after filter
        assert_eq!(result.rows[0][0].display, "2");

        // Page 2 (remaining 1 row)
        let result2 = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            3,
            3,
            vec![SqliteSort { column: "id".into(), direction: "asc".into() }],
            vec![SqliteFilter { column: "val".into(), operator: "gte".into(), value: "b".into() }],
            None,
        )
        .unwrap();

        assert_eq!(result2.rows.len(), 1);
        assert_eq!(result2.total, 4);
        assert_eq!(result2.rows[0][0].display, "5");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_paginated_multi_column_sort() {
        let (dir, db_path) = temp_db("paginated_multi_sort");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE t (a INTEGER, b TEXT);
             INSERT INTO t VALUES (1, 'x');
             INSERT INTO t VALUES (1, 'y');
             INSERT INTO t VALUES (2, 'x');",
        )
        .unwrap();
        drop(conn);

        let result = query_sqlite_table_paginated(
            db_path.to_string_lossy().to_string(),
            "t".into(),
            0,
            10,
            vec![
                SqliteSort { column: "a".into(), direction: "asc".into() },
                SqliteSort { column: "b".into(), direction: "desc".into() },
            ],
            vec![],
            None,
        )
        .unwrap();

        // a=1,b=y; a=1,b=x; a=2,b=x
        assert_eq!(displays_of(&result.rows[0]), vec!["1", "y"]);
        assert_eq!(displays_of(&result.rows[1]), vec!["1", "x"]);
        assert_eq!(displays_of(&result.rows[2]), vec!["2", "x"]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
