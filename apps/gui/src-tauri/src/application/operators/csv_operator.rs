//! CsvOperator: implements Operator trait for CSV files.
//!
//! Migrated from csv_store.rs — keeps data in memory Vec with sort cache.
//! Session is idempotent: same (path, report_root) → same session_id.

use hotech_operator_sdk::{
    ColumnDef, ColumnType, LoadResult, Operator, OperatorError, OperatorInput,
    ProgressEvent, ProgressPhase, QueryParams, QueryResult, SortOrder,
};

// ── CsvTable: in-memory table with sort cache (migrated from csv_store.rs) ──

/// 单张 CSV 表（全部记录在内存中，按需排序/搜索/分页）
struct CsvTable {
    header: Vec<String>,
    records: Vec<Vec<String>>,
    /// 排序缓存: (sort_col, sort_dir) → sorted_indices
    cached_sort: Option<(Option<usize>, SortDir, Vec<usize>)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum SortDir {
    Asc,
    Desc,
}

impl CsvTable {
    fn from_bytes(bytes: &[u8]) -> Result<Self, OperatorError> {
        let mut rdr = csv::ReaderBuilder::new()
            .flexible(true)
            .trim(csv::Trim::All)
            .from_reader(bytes);

        let header: Vec<String> = rdr
            .headers()
            .map_err(|e| OperatorError::Parse(format!("CSV 表头解析失败: {}", e)))?
            .iter()
            .map(|s| s.to_string())
            .collect();

        let mut records: Vec<Vec<String>> = Vec::new();
        for result in rdr.records() {
            let record =
                result.map_err(|e| OperatorError::Parse(format!("CSV 行解析失败: {}", e)))?;
            let row: Vec<String> = record.iter().map(|s| s.to_string()).collect();
            records.push(row);
        }

        Ok(CsvTable {
            header,
            records,
            cached_sort: None,
        })
    }

    fn build_sorted_indices(&self, sort_col: Option<usize>, sort_dir: SortDir) -> Vec<usize> {
        let mut indices: Vec<usize> = (0..self.records.len()).collect();
        if let Some(col) = sort_col {
            if col < self.header.len() {
                indices.sort_by(|&a, &b| {
                    let va = self.records[a].get(col).map(|s| s.as_str()).unwrap_or("");
                    let vb = self.records[b].get(col).map(|s| s.as_str()).unwrap_or("");
                    let clean = |s: &str| s.trim().trim_end_matches('%').replace(',', "");
                    let na = clean(va).parse::<f64>();
                    let nb = clean(vb).parse::<f64>();
                    let cmp = match (na, nb) {
                        (Ok(a), Ok(b)) => a.total_cmp(&b),
                        _ => va.to_lowercase().cmp(&vb.to_lowercase()),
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

    /// 执行查询：排序（命中缓存跳过）→ 搜索 → 分页
    fn query(
        &mut self,
        q_sort_col: Option<usize>,
        q_sort_dir: SortDir,
        q_search: &Option<String>,
        q_offset: usize,
        q_limit: usize,
    ) -> (Vec<Vec<String>>, usize) {
        // 1. 排序（缓存命中则跳过）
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

        // 2. 搜索过滤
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

        // 3. 分页
        let total = filtered_indices.len();
        let end = std::cmp::min(q_offset + q_limit, total);
        let rows: Vec<Vec<String>> = if q_offset < total {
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
    table: CsvTable,
}

// ── CsvOperator ──

/// Operator for CSV files. Keeps data in memory Vec with sort cache.
pub struct CsvOperator {
    store: super::session_store::SessionStore<Session>,
}

impl CsvOperator {
    pub fn new() -> Self {
        CsvOperator {
            store: super::session_store::SessionStore::new(),
        }
    }
}

impl Operator for CsvOperator {
    fn id(&self) -> &str {
        "csv-table"
    }

    fn name(&self) -> &str {
        "CSV 表格"
    }

    fn extensions(&self) -> &[&str] {
        &["csv"]
    }

    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError> {
        // 幂等检查：同 (report_root, path) 复用已有 session
        if let Some(existing_id) = self.store.find_existing(&input.report_root, &input.path) {
            let total = self
                .store
                .with_session(&existing_id, |s| s.table.records.len())
                .unwrap_or(0);
            return Ok(LoadResult {
                db_path: format!("memory://{}", existing_id),
                total_records: total,
                render: "csv-table".to_string(),
                session_id: existing_id,
                normalized_db_path: None,
            });
        }

        progress(ProgressEvent {
            phase: ProgressPhase::Loading,
            percent: 0.0,
            message: Some("读取 CSV 文件...".to_string()),
        });

        // 穿越防护：canonicalize 后必须仍在报告根内（绝对路径同样过检）
        let resolved_path = super::resolve_within_root(&input.report_root, &input.path)?;

        let bytes = std::fs::read(&resolved_path).map_err(OperatorError::Io)?;

        progress(ProgressEvent {
            phase: ProgressPhase::Parsing,
            percent: 30.0,
            message: Some("解析 CSV 数据...".to_string()),
        });

        let table = CsvTable::from_bytes(&bytes)?;
        let total = table.records.len();

        progress(ProgressEvent {
            phase: ProgressPhase::Done,
            percent: 100.0,
            message: Some(format!("加载完成，共 {} 行", total)),
        });

        // Store session under idempotent key
        let session = Session { table };
        let session_id = self.store.insert(&input.report_root, &input.path, session);

        Ok(LoadResult {
            db_path: format!("memory://{}", session_id),
            total_records: total,
            render: "csv-table".to_string(),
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
                // Map QueryParams → CsvTable query args
                let sort_col: Option<usize> = params
                    .sort
                    .as_ref()
                    .and_then(|s| session.table.header.iter().position(|h| h == &s.field));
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

                // Build column defs from header
                let columns: Vec<ColumnDef> = session
                    .table
                    .header
                    .iter()
                    .map(|h| ColumnDef {
                        name: h.clone(),
                        col_type: ColumnType::String,
                        label: None,
                    })
                    .collect();

                // Convert rows to JSON values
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
                "csv_op_test_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestEnv { dir }
        }

        fn write_csv(&self, name: &str, content: &str) -> String {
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
    fn test_load_csv() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "name,age\nAlice,30\nBob,25\n");
        let op = CsvOperator::new();

        let result = op
            .load(
                &OperatorInput {
                    path: path.clone(),
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        assert_eq!(result.render, "csv-table");
        assert_eq!(result.total_records, 2);
        assert!(!result.session_id.is_empty());
    }

    #[test]
    fn test_load_idempotent() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "col1,col2\na,b\n");
        let op = CsvOperator::new();

        let input = OperatorInput {
            path: path.clone(),
            report_root: env.root(),
            encoding_override: None,
        };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();

        assert_eq!(r1.session_id, r2.session_id, "same file should return same session");
        assert_eq!(r1.total_records, r2.total_records);
    }

    #[test]
    fn test_query_all() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "name,score\nAlice,90\nBob,60\nCharlie,30\n");
        let op = CsvOperator::new();

        let load = op
            .load(
                &OperatorInput {
                    path,
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        let result = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 0,
                    limit: 100,
                    sort: None,
                    filter: None,
                    search: None,
                },
            )
            .unwrap();

        assert_eq!(result.total, 3);
        assert_eq!(result.rows.len(), 3);
        assert_eq!(result.columns.len(), 2);
        assert_eq!(result.columns[0].name, "name");
    }

    #[test]
    fn test_query_sort() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "name,score\nAlice,90\nBob,60\nCharlie,30\n");
        let op = CsvOperator::new();

        let load = op
            .load(
                &OperatorInput {
                    path,
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        // Sort by score desc
        let result = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 0,
                    limit: 100,
                    sort: Some(hotech_operator_sdk::SortSpec {
                        field: "score".to_string(),
                        order: SortOrder::Desc,
                    }),
                    filter: None,
                    search: None,
                },
            )
            .unwrap();

        assert_eq!(result.rows[0][1], serde_json::Value::String("90".into()));
        assert_eq!(result.rows[1][1], serde_json::Value::String("60".into()));
        assert_eq!(result.rows[2][1], serde_json::Value::String("30".into()));
    }

    #[test]
    fn test_query_search() {
        let env = TestEnv::new();
        let path = env.write_csv(
            "test.csv",
            "name,dept\nAlice,Engineering\nBob,Marketing\nCharlie,Engineering\n",
        );
        let op = CsvOperator::new();

        let load = op
            .load(
                &OperatorInput {
                    path,
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        let result = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 0,
                    limit: 100,
                    sort: None,
                    filter: None,
                    search: Some("engineering".to_string()),
                },
            )
            .unwrap();

        assert_eq!(result.total, 2);
    }

    #[test]
    fn test_query_pagination() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "id\n1\n2\n3\n4\n5\n");
        let op = CsvOperator::new();

        let load = op
            .load(
                &OperatorInput {
                    path,
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        // Page 1
        let r1 = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 0,
                    limit: 2,
                    sort: None,
                    filter: None,
                    search: None,
                },
            )
            .unwrap();
        assert_eq!(r1.total, 5);
        assert_eq!(r1.rows.len(), 2);

        // Page 2
        let r2 = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 2,
                    limit: 2,
                    sort: None,
                    filter: None,
                    search: None,
                },
            )
            .unwrap();
        assert_eq!(r2.rows.len(), 2);

        // Page 3
        let r3 = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 4,
                    limit: 2,
                    sort: None,
                    filter: None,
                    search: None,
                },
            )
            .unwrap();
        assert_eq!(r3.rows.len(), 1);
    }

    #[test]
    fn test_query_session_not_found() {
        let op = CsvOperator::new();
        let result = op.query(
            "nonexistent",
            &QueryParams {
                offset: 0,
                limit: 10,
                sort: None,
                filter: None,
                search: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_sort_numeric_with_percent() {
        let env = TestEnv::new();
        let path = env.write_csv(
            "test.csv",
            "name,cpu\nchrome,12.5\npython,3.2%\nexplorer,1.0%\nnotepad,0.5%\ncmd,0.0\n",
        );
        let op = CsvOperator::new();

        let load = op
            .load(
                &OperatorInput {
                    path,
                    report_root: env.root(),
                    encoding_override: None,
                },
                &progress_cb,
            )
            .unwrap();

        let result = op
            .query(
                &load.session_id,
                &QueryParams {
                    offset: 0,
                    limit: 100,
                    sort: Some(hotech_operator_sdk::SortSpec {
                        field: "cpu".to_string(),
                        order: SortOrder::Asc,
                    }),
                    filter: None,
                    search: None,
                },
            )
            .unwrap();

        // 0.0 < 0.5% < 1.0% < 3.2% < 12.5
        assert_eq!(result.rows[0][1], serde_json::Value::String("0.0".into()));
        assert_eq!(result.rows[1][1], serde_json::Value::String("0.5%".into()));
        assert_eq!(result.rows[2][1], serde_json::Value::String("1.0%".into()));
        assert_eq!(result.rows[3][1], serde_json::Value::String("3.2%".into()));
        assert_eq!(result.rows[4][1], serde_json::Value::String("12.5".into()));
    }

    // ── Stage-01 边缘用例（行为与旧 csv_store 对拍一致，见 tools/parity 探针）──

    /// GBK 编码（非 UTF-8）文件：返回可读错误而不是 panic。
    /// 旧侧 CsvTable::from_reader 同样报 "CSV 表头解析失败: ... invalid utf-8"（逐字对拍一致）。
    #[test]
    fn test_gbk_file_returns_readable_error() {
        let env = TestEnv::new();
        // 名称,数量\n扳手,2\n 的 GBK 编码字节
        let gbk_bytes: &[u8] = &[
            0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0xca, 0xfd, 0xc1, 0xbf, 0x0a, 0xb0, 0xe2, 0xca, 0xd6,
            0x2c, 0x32, 0x0a,
        ];
        let path = env.dir.join("gbk.csv");
        std::fs::write(&path, gbk_bytes).unwrap();

        let op = CsvOperator::new();
        let result = op.load(
            &OperatorInput {
                path: path.to_string_lossy().to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        let err = result.unwrap_err().to_string();
        assert!(err.contains("CSV"), "error should be readable: {}", err);
        assert!(err.to_lowercase().contains("utf-8"), "error should mention utf-8: {}", err);
    }

    /// 列数不齐（ragged）文件：flexible 解析容忍，短行原样保留，不 panic。
    /// 与旧侧 from_reader（同样 flexible(true)）行为一致。
    #[test]
    fn test_ragged_rows_tolerated() {
        let env = TestEnv::new();
        let path = env.write_csv("broken.csv", "id,name,value,note\n1,a,10,x\n2,short\n");
        let op = CsvOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .expect("flexible csv should load");
        assert_eq!(load.total_records, 2);

        let result = op
            .query(&load.session_id, &QueryParams { offset: 0, limit: 10, sort: None, filter: None, search: None })
            .unwrap();
        assert_eq!(result.rows[1].len(), 2, "short row kept as-is");
    }

    /// 同 (report_root, path) 二次加载复用 session_id，且查询穿插其间后仍然幂等。
    #[test]
    fn test_session_reuse_across_reload_and_query() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "id,tag\n1,a\n2,b\n3,c\n");
        let op = CsvOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };

        let first = op.load(&input, &progress_cb).unwrap();
        // 穿插一次带排序的查询（污染排序缓存后再重载）
        op.query(
            &first.session_id,
            &QueryParams {
                offset: 0,
                limit: 10,
                sort: Some(hotech_operator_sdk::SortSpec { field: "tag".into(), order: SortOrder::Desc }),
                filter: None,
                search: None,
            },
        )
        .unwrap();

        let second = op.load(&input, &progress_cb).unwrap();
        assert_eq!(first.session_id, second.session_id, "reload must reuse session");

        let again = op.query(
            &second.session_id,
            &QueryParams { offset: 0, limit: 10, sort: None, filter: None, search: None },
        )
        .unwrap();
        assert_eq!(again.total, 3);
    }

    // ── Task-2: close 语义 ──

    #[test]
    fn close_removes_session_and_reload_creates_new_session_id() {
        let env = TestEnv::new();
        let path = env.write_csv("test.csv", "name,age\nAlice,30\nBob,25\n");
        let op = CsvOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };
        let params = QueryParams { offset: 0, limit: 10, sort: None, filter: None, search: None };

        let first = op.load(&input, &progress_cb).unwrap();
        assert_eq!(op.query(&first.session_id, &params).unwrap().total, 2);

        assert!(op.close(&first.session_id).unwrap(), "close 已存在会话应返回 true");

        // 旧 session 已释放：查询报 SessionNotFound
        let err = op.query(&first.session_id, &params).unwrap_err();
        assert!(
            matches!(err, OperatorError::SessionNotFound(_)),
            "close 后查询应报 SessionNotFound，实际: {}",
            err
        );

        // 同 key 再 load 必须产生新 session_id
        let second = op.load(&input, &progress_cb).unwrap();
        assert_ne!(
            first.session_id, second.session_id,
            "close 后同 key 再 load 应产生新 session_id"
        );
        assert_eq!(op.query(&second.session_id, &params).unwrap().total, 2);
    }

    #[test]
    fn close_unknown_session_returns_false() {
        let op = CsvOperator::new();
        assert!(!op.close("no-such-session").unwrap(), "close 不存在的会话应返回 false");
    }
}
