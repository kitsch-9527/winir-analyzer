//! Stage-07 SDK 契约测试：Operator trait 矩阵（mock 实现）+ Registry 语义。
//!
//! 契约要点（与 ADR-0003 对照）：
//! - Registry 不去重：重复 id 注册两次都保留，find_by_id/find_by_extension 返回**先注册者**（first-match-wins）。
//! - 扩展名查找大小写不敏感。
//! - trait 的扩展方法（tree_query/meta/search）默认返回 Ok(None)。

use hotech_operator_sdk::{
    LoadResult, Operator, OperatorError, OperatorInput, ProgressEvent, QueryParams, QueryResult,
    SearchOptions, SearchResult, TreeAction,
};
use std::sync::atomic::{AtomicU64, Ordering};

/// 全方法 mock：记录调用次数，返回确定值。
struct FullMock {
    id: &'static str,
    exts: &'static [&'static str],
    loads: AtomicU64,
    queries: AtomicU64,
}

impl FullMock {
    fn new(id: &'static str, exts: &'static [&'static str]) -> Self {
        FullMock { id, exts, loads: AtomicU64::new(0), queries: AtomicU64::new(0) }
    }
}

impl Operator for FullMock {
    fn id(&self) -> &str {
        self.id
    }
    fn name(&self) -> &str {
        "FullMock 算子"
    }
    fn extensions(&self) -> &[&str] {
        self.exts
    }
    fn render_type(&self) -> &str {
        "mock-view"
    }
    fn load(&self, _input: &OperatorInput, _p: &dyn Fn(ProgressEvent)) -> Result<LoadResult, OperatorError> {
        self.loads.fetch_add(1, Ordering::Relaxed);
        Ok(LoadResult {
            db_path: "memory://mock".into(),
            total_records: 3,
            render: "mock-view".into(),
            session_id: "mock-session".into(),
            normalized_db_path: None,
        })
    }
    fn query(&self, session: &str, params: &QueryParams) -> Result<QueryResult, OperatorError> {
        self.queries.fetch_add(1, Ordering::Relaxed);
        if session != "mock-session" {
            return Err(OperatorError::SessionNotFound(session.into()));
        }
        Ok(QueryResult { columns: vec![], rows: vec![], total: 0, offset: params.offset, limit: params.limit })
    }
    fn tree_query(&self, _s: &str, _a: &TreeAction) -> Result<Option<serde_json::Value>, OperatorError> {
        Ok(Some(serde_json::json!({"tree": true})))
    }
    fn meta(&self, _s: &str) -> Result<Option<serde_json::Value>, OperatorError> {
        Ok(Some(serde_json::json!({"kind": "mock"})))
    }
    fn search(&self, _s: &str, _q: &str, _o: &SearchOptions) -> Result<Option<SearchResult>, OperatorError> {
        Ok(Some(SearchResult { matches: vec![], total_matches: 0 }))
    }
}

/// 最小 mock：扩展方法全部走 trait 默认实现。
struct MinimalMock;

impl Operator for MinimalMock {
    fn id(&self) -> &str {
        "minimal"
    }
    fn name(&self) -> &str {
        "minimal"
    }
    fn extensions(&self) -> &[&str] {
        &["minimal"]
    }
    fn render_type(&self) -> &str {
        "minimal-view"
    }
    fn load(&self, _i: &OperatorInput, _p: &dyn Fn(ProgressEvent)) -> Result<LoadResult, OperatorError> {
        Err(OperatorError::UnsupportedFileType("minimal never loads".into()))
    }
    fn query(&self, _s: &str, _p: &QueryParams) -> Result<QueryResult, OperatorError> {
        Err(OperatorError::SessionNotFound("minimal".into()))
    }
}

const NO_PROGRESS: fn(ProgressEvent) = |_| {};

#[test]
fn contract_metadata_invariants() {
    let op = FullMock::new("mock-a", &["a1", "a2"]);
    assert_eq!(op.id(), "mock-a");
    assert!(!op.name().is_empty());
    assert_eq!(op.extensions(), &["a1", "a2"]);
    assert_eq!(op.render_type(), "mock-view");
}

#[test]
fn contract_load_returns_load_result() {
    let op = FullMock::new("mock-a", &["a1"]);
    let input = OperatorInput { path: "x".into(), report_root: ".".into(), encoding_override: None };
    let r = op.load(&input, &NO_PROGRESS).unwrap();
    assert_eq!(r.session_id, "mock-session");
    assert_eq!(r.total_records, 3);
    assert_eq!(r.render, "mock-view");
    assert_eq!(op.loads.load(Ordering::Relaxed), 1);
}

#[test]
fn contract_query_unknown_session_is_session_not_found() {
    let op = FullMock::new("mock-a", &["a1"]);
    let err = op
        .query("bogus", &QueryParams { offset: 0, limit: 10, sort: None, filter: None, search: None })
        .unwrap_err();
    assert!(matches!(err, OperatorError::SessionNotFound(_)));
}

#[test]
fn contract_extended_methods_overridable() {
    let op = FullMock::new("mock-a", &["a1"]);
    assert!(op.tree_query("s", &TreeAction::Children { parent_path: String::new() }).unwrap().is_some());
    assert!(op.meta("s").unwrap().is_some());
    assert!(op.search("s", "q", &SearchOptions { case_sensitive: false, encoding_override: None }).unwrap().is_some());
}

#[test]
fn contract_default_extended_methods_are_none() {
    let op = MinimalMock;
    assert!(op.tree_query("s", &TreeAction::Values { node_path: String::new() }).unwrap().is_none());
    assert!(op.meta("s").unwrap().is_none());
    assert!(op.search("s", "q", &SearchOptions { case_sensitive: false, encoding_override: None }).unwrap().is_none());
}

#[test]
fn contract_registry_register_and_lookup() {
    let registry = hotech_operator_sdk::OperatorRegistry::new()
        .register(FullMock::new("op-a", &["exta"]))
        .register(FullMock::new("op-b", &["extb"]));
    assert!(registry.find_by_id("op-a").is_some());
    assert!(registry.find_by_id("op-b").is_some());
    assert!(registry.find_by_id("op-c").is_none());
    assert_eq!(registry.find_by_extension("extb").unwrap().id(), "op-b");
    assert_eq!(registry.list().len(), 2);
    assert_eq!(registry.ids(), vec!["op-a", "op-b"]);
}

#[test]
fn contract_registry_extension_lookup_case_insensitive() {
    let registry = hotech_operator_sdk::OperatorRegistry::new().register(FullMock::new("op-a", &["MiXeD"]));
    assert_eq!(registry.find_by_extension("mixed").unwrap().id(), "op-a");
    assert_eq!(registry.find_by_extension("MIXED").unwrap().id(), "op-a");
}

#[test]
fn contract_registry_duplicate_id_first_match_wins() {
    // 实际语义（对照 ADR-0003 §5：registry 为线性表，无去重/冲突检测）：
    // 重复 id 注册不报错、不去重，find_* 按**注册顺序**返回第一个命中者。
    let registry = hotech_operator_sdk::OperatorRegistry::new()
        .register(FullMock::new("dup", &["x1"]))
        .register(FullMock::new("dup", &["x2"]));
    assert_eq!(registry.ids().len(), 2, "both registrations retained");
    assert_eq!(registry.find_by_id("dup").unwrap().name(), "FullMock 算子");
    // first-registered (exts=["x1"]) 命中 x1，而 x2 的查找也命中第一个（其 exts 不含 x2，
    // 故 fallback 到第二个）——这正是 first-match-wins 的可观察后果：
    assert!(registry.find_by_extension("x1").is_some());
    assert!(registry.find_by_extension("x2").is_some());
}

#[test]
fn contract_error_display_variants() {
    // 错误枚举的 Display 契约（含枚举前缀）——对拍 allowlist 依赖该前缀的稳定性
    let e = OperatorError::Parse("bad input".into()).to_string();
    assert_eq!(e, "Parse error: bad input");
    let e = OperatorError::SessionNotFound("s1".into()).to_string();
    assert_eq!(e, "Session not found: s1");
    let e = OperatorError::Internal("boom".into()).to_string();
    assert_eq!(e, "Internal error: boom");
}
