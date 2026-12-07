//! JsonOperator: implements Operator trait for JSON files.
//!
//! Flattens JSON arrays/objects into a table (rows + columns) using
//! the domain parser, then stores in memory Vec with sort cache.
//! Session is idempotent: same (path, report_root) → same session_id.

use hotech_operator_sdk::{
    ColumnDef, LoadResult, Operator, OperatorError, OperatorInput,
    ProgressEvent, ProgressPhase, QueryParams, QueryResult, SortOrder,
};

use crate::domain::parsers::json::flatten_json;
use crate::domain::table_types::{CellValue, TableData};

/// Alias to disambiguate from hotech_operator_sdk::ColumnType
type DomainColumnType = crate::domain::table_types::ColumnType;

fn domain_col_type_to_sdk(t: &DomainColumnType) -> hotech_operator_sdk::ColumnType {
    match *t {
        DomainColumnType::Integer => hotech_operator_sdk::ColumnType::Integer,
        DomainColumnType::Number => hotech_operator_sdk::ColumnType::Number,
        DomainColumnType::String => hotech_operator_sdk::ColumnType::String,
    }
}

// ── SortDir (same as CsvOperator) ──

#[derive(Debug, Clone, Copy, PartialEq)]
enum SortDir {
    Asc,
    Desc,
}

// ── JsonTable: in-memory table with sort cache ──

struct JsonTable {
    headers: Vec<String>,
    col_types: Vec<hotech_operator_sdk::ColumnType>,
    /// Rows as string arrays (converted from CellValue for uniform query)
    records: Vec<Vec<String>>,
    cached_sort: Option<(Option<usize>, SortDir, Vec<usize>)>,
}

impl JsonTable {
    fn from_table_data(data: TableData) -> Self {
        let headers: Vec<String> = data.headers.iter().map(|h| h.name.clone()).collect();
        let col_types: Vec<hotech_operator_sdk::ColumnType> = data
            .headers
            .iter()
            .map(|h| domain_col_type_to_sdk(&h.col_type))
            .collect();

        let records: Vec<Vec<String>> = data
            .rows
            .iter()
            .map(|row| {
                row.iter()
                    .map(|cell| match cell {
                        CellValue::Null => String::new(),
                        CellValue::String(s) => s.clone(),
                        CellValue::Integer(i) => i.to_string(),
                        CellValue::Number(f) => f.to_string(),
                    })
                    .collect()
            })
            .collect();

        JsonTable {
            headers,
            col_types,
            records,
            cached_sort: None,
        }
    }

    fn build_sorted_indices(&self, sort_col: Option<usize>, sort_dir: SortDir) -> Vec<usize> {
        let mut indices: Vec<usize> = (0..self.records.len()).collect();
        if let Some(col) = sort_col {
            if col < self.headers.len() {
                // Check if column is numeric
                let is_numeric = matches!(
                    self.col_types.get(col),
                    Some(hotech_operator_sdk::ColumnType::Integer)
                        | Some(hotech_operator_sdk::ColumnType::Number)
                );

                indices.sort_by(|&a, &b| {
                    let va = self.records[a].get(col).map(|s| s.as_str()).unwrap_or("");
                    let vb = self.records[b].get(col).map(|s| s.as_str()).unwrap_or("");
                    let cmp = if is_numeric {
                        let na = va.parse::<f64>();
                        let nb = vb.parse::<f64>();
                        match (na, nb) {
                            (Ok(a), Ok(b)) => a.total_cmp(&b),
                            _ => va.cmp(vb),
                        }
                    } else {
                        va.to_lowercase().cmp(&vb.to_lowercase())
                    };
                    match sort_dir {
                        SortDir::Asc => cmp,
                        SortDir::Desc => cmp.reverse(),
                    }
                });
            }
        }
        indices
    }

    fn query(
        &mut self,
        q_sort_col: Option<usize>,
        q_sort_dir: SortDir,
        q_search: &Option<String>,
        q_offset: usize,
        q_limit: usize,
    ) -> (Vec<Vec<String>>, usize) {
        // 1. Sort (skip if cache hit)
        let sorted_indices: &[usize] = match &self.cached_sort {
            Some((cached_col, cached_dir, indices))
                if *cached_col == q_sort_col && *cached_dir == q_sort_dir =>
            {
                indices.as_slice()
            }
            _ => {
                let indices = self.build_sorted_indices(q_sort_col, q_sort_dir);
                self.cached_sort = Some((q_sort_col, q_sort_dir, indices));
                // 安全性：上一行刚以 Some(...) 写入 cached_sort，取回必命中；.2 取排序后的索引。
                &self.cached_sort
                    .as_ref()
                    .expect("cached_sort 刚在上一行写入 Some")
                    .2
            }
        };

        // 2. Search filter
        let search_lower = q_search.as_ref().map(|s| s.to_lowercase());
        let filtered_indices: Vec<usize> = if let Some(ref ql) = search_lower {
            sorted_indices
                .iter()
                .filter(|&&idx| {
                    self.records.get(idx).is_some_and(|row| {
                        row.iter()
                            .any(|cell| cell.to_lowercase().contains(ql.as_str()))
                    })
                })
                .copied()
                .collect()
        } else {
            sorted_indices.to_vec()
        };

        // 3. Paginate
        let total = filtered_indices.len();
        let end = std::cmp::min(q_offset + q_limit, total);
        let rows = if q_offset < total {
            filtered_indices[q_offset..end]
                .iter()
                .map(|&idx| self.records[idx].clone())
                .collect()
        } else {
            Vec::new()
        };

        (rows, total)
    }
}

// ── Session management ──

struct Session {
    table: JsonTable,
}

// ── JsonOperator ──

/// Operator for JSON files. Flattens to table and keeps in memory.
pub struct JsonOperator {
    store: super::session_store::SessionStore<Session>,
}

impl JsonOperator {
    pub fn new() -> Self {
        JsonOperator {
            store: super::session_store::SessionStore::new(),
        }
    }
}

impl Operator for JsonOperator {
    fn id(&self) -> &str {
        "json-table"
    }

    fn name(&self) -> &str {
        "JSON 表格"
    }

    fn extensions(&self) -> &[&str] {
        &["json"]
    }

    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError> {
        // Idempotent check
        if let Some(existing_id) = self.store.find_existing(&input.report_root, &input.path) {
            let total = self
                .store
                .with_session(&existing_id, |s| s.table.records.len())
                .unwrap_or(0);
            return Ok(LoadResult {
                db_path: format!("memory://{}", existing_id),
                total_records: total,
                render: "json-table".to_string(),
                session_id: existing_id,
                normalized_db_path: None,
            });
        }

        progress(ProgressEvent {
            phase: ProgressPhase::Loading,
            percent: 0.0,
            message: Some("读取 JSON 文件...".to_string()),
        });

        // 穿越防护：canonicalize 后必须仍在报告根内（绝对路径同样过检）
        let resolved_path = super::resolve_within_root(&input.report_root, &input.path)?;

        let bytes = std::fs::read(&resolved_path).map_err(OperatorError::Io)?;

        progress(ProgressEvent {
            phase: ProgressPhase::Parsing,
            percent: 30.0,
            message: Some("解析 JSON 数据...".to_string()),
        });

        let table_data = flatten_json(&bytes).map_err(|e| OperatorError::Parse(e.message))?;
        let total = table_data.rows.len();

        progress(ProgressEvent {
            phase: ProgressPhase::Done,
            percent: 100.0,
            message: Some(format!("加载完成，共 {} 行", total)),
        });

        let session = Session {
            table: JsonTable::from_table_data(table_data),
        };
        let session_id = self.store.insert(&input.report_root, &input.path, session);

        Ok(LoadResult {
            db_path: format!("memory://{}", session_id),
            total_records: total,
            render: "json-table".to_string(),
            session_id,
            normalized_db_path: None,
        })
    }

    fn close(&self, session_id: &str) -> Result<bool, OperatorError> {
        Ok(self.store.remove_by_id(session_id).is_some())
    }

    fn query(
        &self,
        session_id: &str,
        params: &QueryParams,
    ) -> Result<QueryResult, OperatorError> {
        self.store
            .with_session_mut(session_id, |session| {
                let sort_col: Option<usize> = params
                    .sort
                    .as_ref()
                    .and_then(|s| session.table.headers.iter().position(|h| h == &s.field));
                let sort_dir = match params.sort.as_ref().map(|s| &s.order) {
                    Some(SortOrder::Desc) => SortDir::Desc,
                    _ => SortDir::Asc,
                };

                let (rows, total) = session.table.query(
                    sort_col,
                    sort_dir,
                    &params.search,
                    params.offset,
                    params.limit,
                );

                let columns: Vec<ColumnDef> = session
                    .table
                    .headers
                    .iter()
                    .zip(session.table.col_types.iter())
                    .map(|(h, t)| ColumnDef {
                        name: h.clone(),
                        col_type: t.clone(),
                        label: None,
                    })
                    .collect();

                let json_rows: Vec<Vec<serde_json::Value>> = rows
                    .iter()
                    .map(|row| {
                        row.iter()
                            .map(|cell| serde_json::Value::String(cell.clone()))
                            .collect()
                    })
                    .collect();

                Ok(QueryResult {
                    columns,
                    rows: json_rows,
                    total,
                    offset: params.offset,
                    limit: params.limit,
                })
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))?
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct TestEnv {
        dir: std::path::PathBuf,
    }

    impl TestEnv {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "json_op_test_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestEnv { dir }
        }

        fn write_json(&self, name: &str, content: &str) -> String {
            let path = self.dir.join(name);
            let mut f = std::fs::File::create(&path).unwrap();
            f.write_all(content.as_bytes()).unwrap();
            path.to_string_lossy().to_string()
        }

        fn root(&self) -> String {
            self.dir.to_string_lossy().to_string()
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn progress_cb(_: ProgressEvent) {}

    #[test]
    fn test_load_json_array() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"name":"Alice","age":30},{"name":"Bob","age":25}]"#);
        let op = JsonOperator::new();

        let result = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        assert_eq!(result.render, "json-table");
        assert_eq!(result.total_records, 2);
    }

    #[test]
    fn test_load_json_object() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"{"os":"Windows","version":"10"}"#);
        let op = JsonOperator::new();

        let result = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        assert_eq!(result.total_records, 1);
    }

    #[test]
    fn test_idempotent() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"a":1}]"#);
        let op = JsonOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();
        assert_eq!(r1.session_id, r2.session_id);
    }

    #[test]
    fn test_query_all() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"name":"Alice","score":90},{"name":"Bob","score":60}]"#);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();
        let result = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 100, sort: None, filter: None, search: None,
        }).unwrap();

        assert_eq!(result.total, 2);
        assert_eq!(result.columns.len(), 2);
    }

    #[test]
    fn test_query_sort() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"name":"Alice","score":90},{"name":"Bob","score":60},{"name":"Charlie","score":30}]"#);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();

        // Sort by score desc
        let result = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 100,
            sort: Some(hotech_operator_sdk::SortSpec { field: "score".to_string(), order: SortOrder::Desc }),
            filter: None, search: None,
        }).unwrap();

        assert_eq!(result.rows[0][1], serde_json::Value::String("90".into()));
        assert_eq!(result.rows[1][1], serde_json::Value::String("60".into()));
        assert_eq!(result.rows[2][1], serde_json::Value::String("30".into()));
    }

    #[test]
    fn test_query_search() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"name":"Alice","dept":"Engineering"},{"name":"Bob","dept":"Marketing"},{"name":"Charlie","dept":"Engineering"}]"#);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();
        let result = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 100, sort: None, filter: None,
            search: Some("engineering".to_string()),
        }).unwrap();

        assert_eq!(result.total, 2);
    }

    #[test]
    fn test_query_pagination() {
        let env = TestEnv::new();
        let json = r#"[{"id":1},{"id":2},{"id":3},{"id":4},{"id":5}]"#;
        let path = env.write_json("test.json", json);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();

        let r1 = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 2, sort: None, filter: None, search: None,
        }).unwrap();
        assert_eq!(r1.total, 5);
        assert_eq!(r1.rows.len(), 2);

        let r2 = op.query(&load.session_id, &QueryParams {
            offset: 2, limit: 2, sort: None, filter: None, search: None,
        }).unwrap();
        assert_eq!(r2.rows.len(), 2);

        let r3 = op.query(&load.session_id, &QueryParams {
            offset: 4, limit: 2, sort: None, filter: None, search: None,
        }).unwrap();
        assert_eq!(r3.rows.len(), 1);
    }

    #[test]
    fn test_nested_json() {
        let env = TestEnv::new();
        let path = env.write_json("test.json", r#"[{"system":{"os":"Windows","arch":"x64"},"user":{"name":"admin"}}]"#);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();
        let result = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 100, sort: None, filter: None, search: None,
        }).unwrap();

        assert_eq!(result.total, 1);
        let col_names: Vec<&str> = result.columns.iter().map(|c| c.name.as_str()).collect();
        assert!(col_names.contains(&"system.os"));
        assert!(col_names.contains(&"system.arch"));
        assert!(col_names.contains(&"user.name"));
    }

    #[test]
    fn test_session_not_found() {
        let op = JsonOperator::new();
        let result = op.query("nonexistent", &QueryParams {
            offset: 0, limit: 10, sort: None, filter: None, search: None,
        });
        assert!(result.is_err());
    }

    // ── Stage-03 边缘用例 ──

    /// 损坏 JSON：返回可读错误（含「JSON 解析失败」前缀）而不是 panic。
    /// 旧侧 load_json_table 的 flatten_json 报同源消息（对拍误差仅 SDK 错误前缀，见 allowlist）。
    #[test]
    fn test_broken_json_readable_error() {
        let env = TestEnv::new();
        let path = env.write_json("broken.json", "{\n  \"name\": \"残缺\",\n  \"items\": [1, 2, 3,\n  \"nested\": {\"a\": 1");
        let op = JsonOperator::new();

        let result = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb);
        let err = result.unwrap_err().to_string();
        assert!(err.contains("JSON"), "error should be readable: {}", err);
    }

    /// 深层嵌套（≥5 层）结构保真：flatten 后叶子值逐字保留。
    #[test]
    fn test_deep_nesting_fidelity() {
        let env = TestEnv::new();
        // 6 层嵌套：a.b.c.d.e.f = "deep_value"，同级数组字段保证列表行
        let deep = r#"[{"l1":{"l2":{"l3":{"l4":{"l5":{"l6":"deep_value","n":42}}}},"sibling":"ok"}},{"l1":{"l2":{"l3":{"l4":{"l5":{"l6":"second","n":-7}}}},"sibling":"also"}}]"#;
        let path = env.write_json("deep.json", deep);
        let op = JsonOperator::new();

        let load = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb).unwrap();
        let result = op.query(&load.session_id, &QueryParams {
            offset: 0, limit: 100, sort: None, filter: None, search: None,
        }).unwrap();

        assert_eq!(result.total, 2, "both array elements flatten to rows");
        let col_names: Vec<String> = result.columns.iter().map(|c| c.name.clone()).collect();
        let find = |name: &str| col_names.iter().position(|c| c == name).expect("column exists");
        let l6 = find("l1.l2.l3.l4.l5.l6");
        let n = find("l1.l2.l3.l4.l5.n");
        assert_eq!(result.rows[0][l6], serde_json::Value::String("deep_value".into()));
        assert_eq!(result.rows[0][n], serde_json::Value::String("42".into()));
        assert_eq!(result.rows[1][l6], serde_json::Value::String("second".into()));
        assert_eq!(result.rows[1][n], serde_json::Value::String("-7".into()));
    }

    /// 同 (report_root, path) 幂等复用 session_id，且重载后数据仍可查询。
    #[test]
    fn test_session_reuse_after_query() {
        let env = TestEnv::new();
        let path = env.write_json("reuse.json", r#"[{"id":1},{"id":2},{"id":3}]"#);
        let op = JsonOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };

        let first = op.load(&input, &progress_cb).unwrap();
        op.query(&first.session_id, &QueryParams {
            offset: 1, limit: 1, sort: None, filter: None, search: None,
        }).unwrap();
        let second = op.load(&input, &progress_cb).unwrap();

        assert_eq!(first.session_id, second.session_id, "same key must reuse session");
        let again = op.query(&second.session_id, &QueryParams {
            offset: 0, limit: 10, sort: None, filter: None, search: None,
        }).unwrap();
        assert_eq!(again.total, 3);
    }
}
