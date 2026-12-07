//! TextOperator: implements Operator trait for text/log files.
//!
//! Uses mmap + anchor index for efficient line access.
//! Implements meta() and search() via the text_store helpers.
//! Session is idempotent: same (path, report_root) → same session_id.

use hotech_operator_sdk::{
    LoadResult, Operator, OperatorError, OperatorInput,
    ProgressEvent, ProgressPhase, QueryParams, QueryResult,
    SearchMatch, SearchOptions, SearchResult,
};
use crate::application::text_store;

// ── Session management ──

struct Session {
    path: String,
    report_root: String,
    total_lines: u64,
    total_bytes: u64,
    encoding: String,
    /// 采集端声明的字节编码（EPI v2 §4.2，`source.encoding` 透传）——query/search 复用，
    /// 保证「加载时怎么解、翻页时也怎么解」（否则同会话前后页编码不一致）。
    encoding_override: Option<String>,
}

// ── TextOperator ──

/// Operator for text/log files. Uses mmap + anchor index.
pub struct TextOperator {
    store: super::session_store::SessionStore<Session>,
}

impl TextOperator {
    pub fn new() -> Self {
        TextOperator {
            store: super::session_store::SessionStore::new(),
        }
    }
}

impl Operator for TextOperator {
    fn id(&self) -> &str {
        "text-view"
    }

    fn name(&self) -> &str {
        "文本/日志"
    }

    fn extensions(&self) -> &[&str] {
        &["txt", "log", "csv", "md", "json", "xml", "ini", "cfg", "conf"]
    }

    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError> {
        // Idempotent check——**幂等键含编码**：同一文件按不同 source.encoding 解码得到
        // 不同内容，复用会话会让「改编码后重载」拿回旧解码（见 SessionStore::find_existing_variant）。
        let variant = input.encoding_override.as_deref().unwrap_or("");
        if let Some(existing_id) =
            self.store
                .find_existing_variant(&input.report_root, &input.path, variant)
        {
            let total = self
                .store
                .with_session(&existing_id, |s| s.total_lines as usize)
                .unwrap_or(0);
            return Ok(LoadResult {
                db_path: format!("text://{}", existing_id),
                total_records: total,
                render: "text-view".to_string(),
                session_id: existing_id,
                normalized_db_path: None,
            });
        }

        progress(ProgressEvent {
            phase: ProgressPhase::Loading,
            percent: 0.0,
            message: Some("读取文本文件...".to_string()),
        });

        // Use text_store's load_text_meta to get metadata.
        // encoding_override：消费端 MUST 尊重采集端声明的 source.encoding（EPI v2 §4.2）——
        // GBK 日志 / UTF-16 reg 是现场常态，猜错就是乱码证据。
        let meta = text_store::load_text_meta_sync(
            &input.report_root,
            &input.path,
            input.encoding_override.as_deref(),
        )
        .map_err(OperatorError::Internal)?;

        progress(ProgressEvent {
            phase: ProgressPhase::Done,
            percent: 100.0,
            message: Some(format!("加载完成，共 {} 行", meta.total_lines)),
        });

        let session = Session {
            path: input.path.clone(),
            report_root: input.report_root.clone(),
            total_lines: meta.total_lines,
            total_bytes: meta.total_bytes,
            encoding: meta.encoding.clone(),
            encoding_override: input.encoding_override.clone(),
        };
        let session_id = self
            .store
            .insert_variant(&input.report_root, &input.path, variant, session);

        Ok(LoadResult {
            db_path: format!("text://{}", session_id),
            total_records: meta.total_lines as usize,
            render: "text-view".to_string(),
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
        // Extract path fields without holding the lock across the text_store call
        let (report_root, path, enc) = self
            .store
            .with_session(session_id, |s| {
                (
                    s.report_root.clone(),
                    s.path.clone(),
                    s.encoding_override.clone(),
                )
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))?;

        // Use text_store's load_text_lines_sync to get lines（编码与加载时一致）
        let payload = text_store::load_text_lines_sync(
            &report_root,
            &path,
            params.offset as u64,
            params.limit as u64,
            enc.as_deref(),
        )
        .map_err(OperatorError::Internal)?;

        let rows: Vec<Vec<serde_json::Value>> = payload
            .lines
            .into_iter()
            .map(|line| vec![serde_json::Value::String(line)])
            .collect();

        Ok(QueryResult {
            columns: vec![hotech_operator_sdk::ColumnDef {
                name: "content".to_string(),
                col_type: hotech_operator_sdk::ColumnType::String,
                label: None,
            }],
            rows,
            total: payload.total_lines as usize,
            offset: params.offset,
            limit: params.limit,
        })
    }

    fn meta(&self, session_id: &str) -> Result<Option<serde_json::Value>, OperatorError> {
        let meta = self
            .store
            .with_session(session_id, |s| {
                serde_json::json!({
                    "total_lines": s.total_lines,
                    "total_bytes": s.total_bytes,
                    "encoding": s.encoding,
                })
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))?;

        Ok(Some(meta))
    }

    fn search(
        &self,
        session_id: &str,
        query: &str,
        options: &SearchOptions,
    ) -> Result<Option<SearchResult>, OperatorError> {
        // Extract path fields without holding the lock across the text_store call
        let (report_root, path, enc) = self
            .store
            .with_session(session_id, |s| {
                (
                    s.report_root.clone(),
                    s.path.clone(),
                    s.encoding_override.clone(),
                )
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))?;

        // 编码优先级：调用方显式 override（用户在 UI 上指定）> 采集端声明的 source.encoding。
        // 两者都空 → text_store 走自身探测/缺省（旧包行为）。
        let result = text_store::search_text_sync(
            &report_root,
            &path,
            query,
            options.case_sensitive,
            options.encoding_override.as_deref().or(enc.as_deref()),
        )
        .map_err(OperatorError::Internal)?;

        let matches = result
            .matches
            .into_iter()
            .map(|m| SearchMatch {
                line: m.line,
                col_start: m.col_start,
                col_end: m.col_end,
            })
            .collect();

        Ok(Some(SearchResult {
            matches,
            total_matches: result.total_matches,
        }))
    }

    fn cancel_search(&self, _session_id: &str) -> Result<(), OperatorError> {
        // Text store uses path-based cancel, not session-based.
        // For now, this is a no-op. The legacy cancel_search command
        // can still be used directly if needed.
        Ok(())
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
                "text_op_test_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestEnv { dir }
        }

        fn write_text(&self, name: &str, content: &str) -> String {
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
    fn test_load_text() {
        let env = TestEnv::new();
        // Use enough content to get a reasonable line estimate
        // AnchoredIndex estimates: file_size / 80 bytes_per_line
        let lines: Vec<String> = (0..100).map(|i| format!("line {} with some padding data here", i)).collect();
        let content = lines.join("
");
        let path = env.write_text("test.txt", &content);
        let op = TextOperator::new();

        let result = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        assert_eq!(result.render, "text-view");
        assert!(result.total_records > 0, "should estimate > 0 lines, got {}", result.total_records);
    }

    #[test]
    fn test_idempotent() {
        let env = TestEnv::new();
        let path = env.write_text("test.txt", "hello
world
");
        let op = TextOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();
        assert_eq!(r1.session_id, r2.session_id);
    }

    #[test]
    fn test_query_lines() {
        let env = TestEnv::new();
        let content = "line1
line2
line3
line4
line5
";
        let path = env.write_text("test.txt", content);
        let op = TextOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .query(&load.session_id, &QueryParams {
                offset: 1, limit: 2, sort: None, filter: None, search: None,
            })
            .unwrap();

        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.rows[0][0], serde_json::Value::String("line2".into()));
        assert_eq!(result.rows[1][0], serde_json::Value::String("line3".into()));
    }

    #[test]
    fn test_meta() {
        let env = TestEnv::new();
        let lines: Vec<String> = (0..100).map(|i| format!("line {} with some padding data here", i)).collect();
        let content = lines.join("
");
        let path = env.write_text("test.txt", &content);
        let op = TextOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let meta = op.meta(&load.session_id).unwrap();
        assert!(meta.is_some());
        let meta = meta.unwrap();
        assert!(meta["total_lines"].as_u64().unwrap() > 0, "should estimate > 0 lines");
        assert!(meta["total_bytes"].as_u64().unwrap() > 0);
    }

    #[test]
    fn test_search() {
        let env = TestEnv::new();
        let content = "hello world
foo bar
hello again
";
        let path = env.write_text("test.txt", content);
        let op = TextOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .search(
                &load.session_id,
                "hello",
                &SearchOptions { case_sensitive: false, encoding_override: None },
            )
            .unwrap();

        assert!(result.is_some());
        let result = result.unwrap();
        assert_eq!(result.total_matches, 2);
    }

    #[test]
    fn test_search_case_sensitive() {
        let env = TestEnv::new();
        let content = "Hello
hello
HELLO
";
        let path = env.write_text("test.txt", content);
        let op = TextOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        // Case insensitive
        let result = op
            .search(&load.session_id, "hello", &SearchOptions { case_sensitive: false, encoding_override: None })
            .unwrap()
            .unwrap();
        assert_eq!(result.total_matches, 3);

        // Case sensitive
        let result = op
            .search(&load.session_id, "hello", &SearchOptions { case_sensitive: true, encoding_override: None })
            .unwrap()
            .unwrap();
        assert_eq!(result.total_matches, 1);
    }

    #[test]
    fn test_session_not_found() {
        let op = TextOperator::new();
        let result = op.query("nonexistent", &QueryParams {
            offset: 0, limit: 10, sort: None, filter: None, search: None,
        });
        assert!(result.is_err());
    }

    // ── Stage-02 边缘用例 ──

    /// 含 NUL/控制字节的文件：加载与逐行读取不 panic，字节原样保留在行内容中。
    /// 与旧侧一致：两侧共用同一 text_store mmap/解码实现（cross-repo 由对拍探针保证）。
    #[test]
    fn test_binary_ish_tolerated() {
        let env = TestEnv::new();
        let path = env.dir.join("binary.txt");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all("text start\n".as_bytes()).unwrap();
        f.write_all(&[0x00, 0x01, 0x02, 0xff]).unwrap();
        f.write_all("\nend\n".as_bytes()).unwrap();

        let op = TextOperator::new();
        let load = op
            .load(&OperatorInput {
                path: path.to_string_lossy().to_string(),
                report_root: env.root(),
                encoding_override: None,
            }, &progress_cb)
            .expect("binary-ish should load");
        // total_records 是估算行数（AnchoredIndex 按字节估），不做精确断言
        let result = op.query(&load.session_id, &QueryParams {
            offset: 1, limit: 1, sort: None, filter: None, search: None,
        }).expect("query line 1");
        let row = &result.rows[0][0];
        let s = row.as_str().expect("line is string");
        assert!(s.contains('\u{0}'), "NUL byte must be preserved, got {:?}", s);
    }

    /// 同 (report_root, path) 幂等复用 session_id（text:// 协议）。
    #[test]
    fn test_idempotent_session_reuse() {
        let env = TestEnv::new();
        let path = env.write_text("same.txt", "a\nb\nc\n");
        let op = TextOperator::new();
        let input = OperatorInput {
            path: path.clone(),
            report_root: env.root(),
            encoding_override: None,
        };

        let first = op.load(&input, &progress_cb).unwrap();
        // 穿插一次查询后重载
        op.query(&first.session_id, &QueryParams {
            offset: 0, limit: 2, sort: None, filter: None, search: None,
        }).unwrap();
        let second = op.load(&input, &progress_cb).unwrap();

        assert_eq!(first.session_id, second.session_id, "same key must reuse session");
        assert!(second.db_path.starts_with("text://"));
    }

    /// EPI v2 §4.2：采集端声明的 `source.encoding` 必须被尊重（MUST NOT 猜测）。
    /// GBK 字节按 `encoding_override = "gbk"` 解出中文；同一会话的 query 复用该声明。
    #[test]
    fn test_honors_encoding_override() {
        let env = TestEnv::new();
        let path = env.dir.join("gbk.txt");
        // "中文测试" 的 GBK 字节（D6D0 CEC4 B2E2 CAD4）+ 换行
        let mut bytes: Vec<u8> = vec![0xD6, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4];
        bytes.push(b'\n');
        std::fs::write(&path, &bytes).unwrap();

        let op = TextOperator::new();
        let input = OperatorInput {
            path: path.to_string_lossy().to_string(),
            report_root: env.root(),
            encoding_override: Some("gbk".to_string()),
        };
        let load = op.load(&input, &progress_cb).unwrap();
        let result = op
            .query(&load.session_id, &QueryParams {
                offset: 0, limit: 5, sort: None, filter: None, search: None,
            })
            .unwrap();
        let joined: String = result
            .rows
            .iter()
            .map(|r| r[0].as_str().unwrap_or(""))
            .collect();
        assert!(
            joined.contains("中文测试"),
            "GBK 声明必须被尊重，实得 {:?}",
            joined
        );
    }
}
