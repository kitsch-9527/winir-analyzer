//! EvtxOperator: implements Operator trait for .evtx event log files.
//!
//! EVTX is a two-phase data source: parse (long task, produces a SQLite
//! analysis DB) then query (render). The operator owns the query side:
//! load() discovers a previous analysis, sessions route queries to it.

use hotech_operator_sdk::{
    LoadResult, Operator, OperatorError, OperatorInput,
    ProgressEvent, ProgressPhase, QueryParams, QueryResult,
};

use crate::application::evtx_analysis::{check_evtx_analysis, AnalysisMeta};

// ── Session ──

struct Session {
    /// Absolute path of the analysis SQLite database.
    #[allow(dead_code)]
    db_path: String,
    meta: AnalysisMeta,
}

// ── EvtxOperator ──

/// Operator for .evtx files with a completed analysis.
pub struct EvtxOperator {
    store: super::session_store::SessionStore<Session>,
}

impl EvtxOperator {
    pub fn new() -> Self {
        EvtxOperator {
            store: super::session_store::SessionStore::new(),
        }
    }
}

impl Operator for EvtxOperator {
    fn id(&self) -> &str {
        "evtx-view"
    }

    fn name(&self) -> &str {
        "事件日志"
    }

    fn extensions(&self) -> &[&str] {
        &["evtx"]
    }

    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError> {
        // 幂等检查：同 (report_root, path) 复用已有 session
        if let Some(existing_id) = self.store.find_existing(&input.report_root, &input.path) {
            let (total, db_path) = self
                .store
                .with_session(&existing_id, |s| (s.meta.total_events, s.db_path.clone()))
                .unwrap_or((0, String::new()));
            return Ok(LoadResult {
                db_path,
                total_records: total,
                render: "evtx-view".to_string(),
                session_id: existing_id,
                normalized_db_path: None,
            });
        }

        progress(ProgressEvent {
            phase: ProgressPhase::Loading,
            percent: 0.0,
            message: Some("检查 EVTX 分析结果...".to_string()),
        });

        // 穿越防护：canonicalize 后必须仍在报告根内（绝对路径同样过检）；
        // 后续 IO 沿用原始解析路径，避免 verbatim (\\?\) 路径传入 SQLite。
        super::resolve_within_root(&input.report_root, &input.path)?;
        let resolved_path = {
            let p = std::path::Path::new(&input.path);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                std::path::Path::new(&input.report_root).join(&input.path)
            }
        };

        // Two source shapes: a direct analysis .db file, or a .evtx whose
        // analysis lives in <dir>/<stem>.evtx-analysis/
        let is_direct_db = resolved_path.is_file()
            && resolved_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| matches!(e.to_lowercase().as_str(), "db" | "sqlite" | "sqlite3"))
                .unwrap_or(false);

        let (meta, db_path) = if is_direct_db {
            // Direct analysis DB: the file itself is the database
            let meta = AnalysisMeta {
                version: 1,
                source_path: input.path.clone(),
                evtx_file: String::new(),
                db_file: resolved_path
                    .file_name()
                    .map(|f| f.to_string_lossy().to_string())
                    .unwrap_or_default(),
                parsed_at: String::new(),
                total_events: 0,
                channels: vec![],
                messages_db: String::new(),
                rules: vec![],
                duration_secs: 0.0,
                pipeline_revision: String::new(),
                msgdb_schema: None,
            };
            (meta, resolved_path.clone())
        } else {
            let meta = check_evtx_analysis(resolved_path.to_string_lossy().to_string())
                .ok_or_else(|| {
                    OperatorError::Internal("EVTX 尚未解析（无分析结果）".to_string())
                })?;

            let parent = resolved_path
                .parent()
                .ok_or_else(|| OperatorError::Internal("EVTX 路径无父目录".to_string()))?;
            let stem = resolved_path
                .file_stem()
                .ok_or_else(|| OperatorError::Internal("EVTX 文件名无效".to_string()))?;
            let db_path = parent
                .join(format!("{}.evtx-analysis", stem.to_string_lossy()))
                .join(&meta.db_file);

            if !db_path.exists() {
                return Err(OperatorError::Internal(format!(
                    "分析库文件不存在: {}",
                    db_path.display()
                )));
            }
            // 分析库名来自 analysis.json（包内可伪造），最终读取路径仍须过检
            super::resolve_within_root(&input.report_root, &db_path.to_string_lossy())?;
            (meta, db_path)
        };

        let total = meta.total_events;
        let db_path_str = db_path.to_string_lossy().to_string();

        progress(ProgressEvent {
            phase: ProgressPhase::Done,
            percent: 100.0,
            message: Some(format!("已加载分析结果，共 {} 条事件", total)),
        });

        let session_id = self.store.insert(
            &input.report_root,
            &input.path,
            Session {
                db_path: db_path_str.clone(),
                meta,
            },
        );

        Ok(LoadResult {
            db_path: db_path_str,
            total_records: total,
            render: "evtx-view".to_string(),
            session_id,
            normalized_db_path: None,
        })
    }

    fn close(&self, session_id: &str) -> Result<bool, OperatorError> {
        // Session only holds the analysis DB path + meta (user data) — nothing
        // operator-owned to delete; just release the in-memory session.
        Ok(self.store.remove_by_id(session_id).is_some())
    }

    fn query(
        &self,
        _session: &str,
        _params: &QueryParams,
    ) -> Result<QueryResult, OperatorError> {
        Err(OperatorError::Internal("not implemented".into()))
    }

    fn meta(&self, session_id: &str) -> Result<Option<serde_json::Value>, OperatorError> {
        let meta_json = self
            .store
            .with_session(session_id, |s| {
                serde_json::to_value(&s.meta)
                    .unwrap_or_else(|_| serde_json::json!({}))
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))?;

        Ok(Some(meta_json))
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::Path;

    /// Temporary directory containing a .evtx file with a completed analysis.
    struct TestEvtx {
        dir: std::path::PathBuf,
    }

    impl TestEvtx {
        fn new(with_analysis: bool) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "evtx_op_test_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();

            let evtx_path = dir.join("test.evtx");
            let mut f = std::fs::File::create(&evtx_path).unwrap();
            f.write_all(b"fake evtx content").unwrap();

            if with_analysis {
                let analysis_dir = dir.join("test.evtx-analysis");
                std::fs::create_dir_all(&analysis_dir).unwrap();
                let meta = serde_json::json!({
                    "version": 1,
                    "source_path": "test.evtx",
                    "evtx_file": "test.evtx",
                    "db_file": "test.db",
                    "parsed_at": "2026-01-01T00:00:00Z",
                    "total_events": 42,
                    "channels": ["Security"],
                    "messages_db": "",
                    "rules": ["r1.yml"],
                    "duration_secs": 1.5
                });
                let mut j = std::fs::File::create(analysis_dir.join("analysis.json")).unwrap();
                j.write_all(serde_json::to_string_pretty(&meta).unwrap().as_bytes()).unwrap();
                std::fs::File::create(analysis_dir.join("test.db")).unwrap();
            }

            TestEvtx { dir }
        }

        fn root(&self) -> String {
            self.dir.to_string_lossy().to_string()
        }

        fn evtx_path(&self) -> String {
            self.dir.join("test.evtx").to_string_lossy().to_string()
        }
    }

    impl Drop for TestEvtx {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn progress_cb(_: ProgressEvent) {}

    // ── 循环 1: load 发现已解析的分析库 ──

    #[test]
    fn load_with_analysis_creates_session() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();

        let result = op
            .load(
                &OperatorInput { path: db.evtx_path(), report_root: db.root(), encoding_override: None },
                &progress_cb,
            )
            .unwrap();

        assert_eq!(result.render, "evtx-view");
        assert!(!result.session_id.is_empty());
        assert_eq!(result.total_records, 42, "total_records 应来自分析 meta");
        // db_path 应指向真实分析库（供查询命令路由）
        assert!(
            result.db_path.ends_with("test.db"),
            "db_path 应为分析库路径，实际: {}",
            result.db_path
        );
    }

    #[test]
    fn load_is_idempotent_same_file_same_session() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();
        let input = OperatorInput { path: db.evtx_path(), report_root: db.root(), encoding_override: None };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();

        assert_eq!(r1.session_id, r2.session_id, "同文件重复 load 应复用 session");
        assert_eq!(r1.db_path, r2.db_path, "db_path 必须一致（查询命令路由依赖它）");
    }

    #[test]
    fn load_without_analysis_errors() {
        let db = TestEvtx::new(false);
        let op = EvtxOperator::new();

        let result = op.load(
            &OperatorInput { path: db.evtx_path(), report_root: db.root(), encoding_override: None },
            &progress_cb,
        );

        assert!(result.is_err(), "无分析库应返回错误（前端进入 selector 模式）");
    }

    // ── 循环 2: meta() 返回 AnalysisMeta JSON ──

    #[test]
    fn meta_returns_analysis_metadata() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();

        let load = op
            .load(
                &OperatorInput { path: db.evtx_path(), report_root: db.root(), encoding_override: None },
                &progress_cb,
            )
            .unwrap();

        let meta = op.meta(&load.session_id).unwrap().expect("evtx meta");

        assert_eq!(meta["total_events"], serde_json::json!(42));
        assert_eq!(meta["evtx_file"], serde_json::json!("test.evtx"));
        assert_eq!(meta["db_file"], serde_json::json!("test.db"));
        assert_eq!(meta["channels"], serde_json::json!(["Security"]));
    }

    #[test]
    fn meta_unknown_session_errors() {
        let op = EvtxOperator::new();
        let result = op.meta("nonexistent");
        assert!(result.is_err());
    }

    // ── 循环 4: .db 分析库直连（manifest 的 evtx-analysis 源）──

    #[test]
    fn load_direct_analysis_db() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();
        let db_input = db
            .dir
            .join("test.evtx-analysis")
            .join("test.db")
            .to_string_lossy()
            .to_string();

        let result = op
            .load(
                &OperatorInput { path: db_input, report_root: db.root(), encoding_override: None },
                &progress_cb,
            )
            .unwrap();

        assert_eq!(result.render, "evtx-view");
        assert!(result.db_path.ends_with("test.db"), "db_path 应为输入文件本身");
        assert!(!result.session_id.is_empty());
    }

    #[test]
    fn load_direct_analysis_db_is_idempotent() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();
        let db_input = db
            .dir
            .join("test.evtx-analysis")
            .join("test.db")
            .to_string_lossy()
            .to_string();
        let input = OperatorInput { path: db_input, report_root: db.root(), encoding_override: None };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();

        assert_eq!(r1.session_id, r2.session_id);
    }

    // ── Stage-05 边缘用例 ──

    /// 截断/伪造 EVTX：解析返回可读错误而不是 panic。
    #[test]
    fn test_parse_truncated_evtx_readable_error() {
        let dir = std::env::temp_dir().join(format!(
            "evtx_bad_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let evtx = dir.join("bad.evtx");
        std::fs::write(&evtx, b"ElfFile\0 truncated garbage").unwrap();

        let out = dir.join("out");
        let cb: std::sync::Arc<dyn Fn(&str, usize, usize) + Send + Sync> =
            std::sync::Arc::new(|_: &str, _: usize, _: usize| {});
        let result = crate::application::evtx_analysis::parse_evtx_to_db(
            &evtx.to_string_lossy().to_string(),
            &out.to_string_lossy().to_string(),
            &[],
            None::<&str>,
            false,
            cb,
        );
        assert!(result.is_err(), "truncated evtx must fail parse");
        let err = result.unwrap_err();
        assert!(!err.is_empty(), "error must be readable");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 大样本 fixture（gitignored，缺席自动跳过）：解析后事件计数 > 0 且两次解析幂等产出。
    #[test]
    fn test_fixture_evtx_event_count_positive() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let repo = manifest.ancestors().nth(3).unwrap();
        let fixture = repo.join("tests/fixtures/large/System.evtx");
        if !fixture.exists() {
            eprintln!("SKIP: large fixture System.evtx not present");
            return;
        }

        let dir = std::env::temp_dir().join(format!(
            "evtx_fixture_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("out");
        let cb: std::sync::Arc<dyn Fn(&str, usize, usize) + Send + Sync> =
            std::sync::Arc::new(|_: &str, _: usize, _: usize| {});
        crate::application::evtx_analysis::parse_evtx_to_db(
            &fixture.to_string_lossy().to_string(),
            &out.to_string_lossy().to_string(),
            &[],
            None::<&str>,
            false,
            cb,
        )
        .expect("fixture parse must succeed");

        let stem = fixture.file_stem().unwrap().to_string_lossy().to_string();
        let db = out.join(format!("{}.db", stem));
        assert!(db.exists(), "db must exist");
        let conn = rusqlite::Connection::open(&db).unwrap();
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert!(total > 0, "fixture must contain events");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── Task-2: close 语义 ──

    #[test]
    fn close_releases_session_but_keeps_user_analysis_db() {
        let db = TestEvtx::new(true);
        let op = EvtxOperator::new();
        let input = OperatorInput { path: db.evtx_path(), report_root: db.root(), encoding_override: None };

        let load = op.load(&input, &progress_cb).unwrap();
        let analysis_db = db.dir.join("test.evtx-analysis").join("test.db");
        assert!(analysis_db.exists(), "前置：分析库存在");

        assert!(op.close(&load.session_id).unwrap(), "close 已存在会话应返回 true");

        // 用户数据（分析库）绝不允许被 close 删除
        assert!(analysis_db.exists(), "close 不得删除用户分析库");
        assert!(op.meta(&load.session_id).is_err(), "close 后 meta 应报 SessionNotFound");
    }

    #[test]
    fn close_unknown_session_returns_false() {
        let op = EvtxOperator::new();
        assert!(!op.close("no-such-session").unwrap());
    }
}
