//! OperatorManager: Tauri commands for the operator system.
//!
//! Provides load_file and query commands that route to the appropriate Operator.

use hotech_operator_sdk::{
    LoadResult, OperatorInput, OperatorRegistry, ProgressEvent,
    QueryParams, QueryResult, SearchOptions, SearchResult, TreeAction, TreeQueryResult,
};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Emitter;

use crate::application::lock::lock_expect;

/// Session information for a loaded file.
struct SessionInfo {
    operator_id: String,
    db_path: String,
}

/// Manages operators and sessions.
pub struct OperatorManager {
    registry: OperatorRegistry,
    sessions: Mutex<HashMap<String, SessionInfo>>,
}

impl OperatorManager {
    /// Create a new OperatorManager with the given registry.
    pub fn new(registry: OperatorRegistry) -> Self {
        OperatorManager {
            registry,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// Close a session: route to its operator, then drop it from the manager.
    ///
    /// Returns `Ok(false)` when the session is unknown to the manager (or the
    /// operator reports it didn't exist); the operator is asked to release any
    /// operator-owned resources before the manager entry is removed.
    ///
    /// 已知限制"会话只增不减"的修复入口：当前命令面无消费者（task-17 收口），
    /// 本方法为该功能立项时预留，故显式豁免 dead_code 而非删除。
    #[allow(dead_code)]
    pub(crate) fn close_session(&self, session_id: &str) -> Result<bool, String> {
        let operator_id = {
            let sessions = lock_expect(&self.sessions, "OperatorManager 的会话表");
            match sessions.get(session_id) {
                Some(info) => info.operator_id.clone(),
                None => return Ok(false),
            }
        };

        let operator = self
            .registry
            .find_by_id(&operator_id)
            .ok_or_else(|| format!("算子不存在: {}", operator_id))?;

        let closed = operator.close(session_id).map_err(|e| e.to_string())?;

        lock_expect(&self.sessions, "OperatorManager 的会话表").remove(session_id);
        Ok(closed)
    }
}

/// Load a file using the appropriate operator.
///
/// Finds the operator by file extension, calls load(), and returns the result.
/// `module` 用于消歧 .db/.sqlite：这类扩展名归 evtx-view（analysis DB）走算子路径，
/// 普通 SQLite 文件则由 `sqlite-view` 走遗留 `sqlite_store` 命令（不经过算子）。
/// （2026-09-18 起 hrlog-view 下线，其 `module: "hrlog"` 提示与 HrLogOperator 一并移除。）
///
/// `encoding` = 采集端在 `report.json` 的 `source.encoding` 里声明的字节编码提示
/// （EPI v2 §4.2）。**消费端 MUST 尊重 MUST NOT 猜测**——前端从 `ReportSource.encoding`
/// 原样透传；`None` = 该源未声明 → 算子按自身探测/缺省策略（向后兼容旧包）。
#[tauri::command]
pub async fn operator_load_file(
    app: tauri::AppHandle,
    path: String,
    report_root: String,
    module: Option<String>,
    encoding: Option<String>,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<LoadResult, String> {
    // Find operator by file extension
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let is_sqlite_ext = matches!(ext.as_str(), "db" | "sqlite" | "sqlite3");
    let operator = match ext.as_str() {
        // `.db`/`.sqlite`/`.sqlite3` 在本仓有**三种语义**，靠**入口**而非扩展名区分
        // （没有任何算子按扩展名认领它们——由 `operators/mod.rs::no_operator_claims_sqlite_extensions` 守住）：
        //   1) 通用多表数据库 → 由 `sqlite-view` 走遗留 `sqlite_store` 命令，不经过本函数；
        //   2) EVTX 分析库     → 必须带 module = "evtx-analysis" → evtx-view；
        //   3) EVTX 消息库     → 不是渲染数据集，由 `parse_evtx_file` 当查表参数用。
        // 所以这里**不用** find_by_extension：那只会返回 None 并掩盖真正的原因。
        "db" | "sqlite" | "sqlite3" => match module.as_deref() {
            Some("evtx-analysis") => manager.registry.find_by_id("evtx-view"),
            _ => None,
        },
        _ => manager.registry.find_by_extension(&ext),
    }
    .ok_or_else(|| {
        if is_sqlite_ext {
            format!(
                ".{ext} 需要 module 提示：算子路径只认 module=\"evtx-analysis\"（EVTX 分析库）；通用 SQLite 请走 sqlite-view"
            )
        } else {
            format!("不支持的文件类型: .{ext}")
        }
    })?;

    // Create progress callback that emits events
    let app_handle = app.clone();
    let progress_cb = move |event: ProgressEvent| {
        let _ = app_handle.emit("operator-progress", &event);
    };

    // Call operator.load() on a blocking thread
    let op = operator.clone();
    let input = OperatorInput {
        path: path.clone(),
        report_root: report_root.clone(),
        encoding_override: encoding,
    };

    let result = tauri::async_runtime::spawn_blocking(move || op.load(&input, &progress_cb))
        .await
        .map_err(|e| format!("加载任务异常: {}", e))?
        .map_err(|e| e.to_string())?;

    // Save session
    let session_id = result.session_id.clone();
    let info = SessionInfo {
        operator_id: operator.id().to_string(),
        db_path: result.db_path.clone(),
    };
    lock_expect(&manager.sessions, "OperatorManager 的会话表").insert(session_id, info);

    Ok(result)
}

/// Query data from a loaded session.
#[tauri::command]
pub async fn operator_query(
    session_id: String,
    params: QueryParams,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<QueryResult, String> {
    let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("会话不存在: {}", session_id))?;

    let operator = manager
        .registry
        .find_by_id(&session.operator_id)
        .ok_or_else(|| format!("算子不存在: {}", session.operator_id))?;

    // Drop the lock before calling query
    drop(sessions);

    operator
        .query(&session_id, &params)
        .map_err(|e| e.to_string())
}

/// Get metadata for a loaded session.
#[tauri::command]
pub async fn operator_meta(
    session_id: String,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<Option<serde_json::Value>, String> {
    let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("会话不存在: {}", session_id))?;

    let operator = manager
        .registry
        .find_by_id(&session.operator_id)
        .ok_or_else(|| format!("算子不存在: {}", session.operator_id))?;

    drop(sessions);

    operator.meta(&session_id).map_err(|e| e.to_string())
}

/// Execute search on a loaded session.
#[tauri::command]
pub async fn operator_search(
    session_id: String,
    query: String,
    options: SearchOptions,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<Option<SearchResult>, String> {
    let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("会话不存在: {}", session_id))?;

    let operator = manager
        .registry
        .find_by_id(&session.operator_id)
        .ok_or_else(|| format!("算子不存在: {}", session.operator_id))?;

    drop(sessions);

    operator
        .search(&session_id, &query, &options)
        .map_err(|e| e.to_string())
}

/// Cancel an ongoing search on a loaded session.
#[tauri::command]
pub async fn operator_cancel_search(
    session_id: String,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<(), String> {
    let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("会话不存在: {}", session_id))?;

    let operator = manager
        .registry
        .find_by_id(&session.operator_id)
        .ok_or_else(|| format!("算子不存在: {}", session.operator_id))?;

    drop(sessions);

    operator.cancel_search(&session_id).map_err(|e| e.to_string())
}

/// Tree navigation query on a loaded session (registry/folder trees).
#[tauri::command]
pub async fn operator_tree_query(
    session_id: String,
    action: TreeAction,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<Option<TreeQueryResult>, String> {
    let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| format!("会话不存在: {}", session_id))?;

    let operator = manager
        .registry
        .find_by_id(&session.operator_id)
        .ok_or_else(|| format!("算子不存在: {}", session.operator_id))?;

    drop(sessions);

    operator
        .tree_query(&session_id, &action)
        .map_err(|e| e.to_string())
}

/// Query paginated events from an EVTX analysis session.
///
/// The analysis DB path is resolved from the session — the frontend
/// never handles DB paths directly.
#[tauri::command]
pub async fn operator_query_events(
    session_id: String,
    offset: usize,
    limit: usize,
    sort_field: Option<String>,
    sort_order: Option<String>,
    filters: Option<crate::application::evtx_analysis::EventsFilters>,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::EventsResult, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::query_events(
        crate::application::evtx_analysis::EventsQuery {
            db_path,
            offset,
            limit,
            sort_field,
            sort_order,
            filters,
        },
    )
}

/// Fetch full detail for a single event from an EVTX analysis session.
#[tauri::command]
pub async fn operator_event_detail(
    session_id: String,
    event_record_id: i64,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::EventDetail, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::get_event_detail(db_path, event_record_id)
}

/// Aggregated statistics (stat_* tables) from an EVTX analysis session.
#[tauri::command]
pub async fn operator_event_stats(
    session_id: String,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::EventStats, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::query_event_stats(&db_path)
}

/// Distinct dropdown values for the EVTX filter dialog (session-routed).
/// 前端按会话缓存一次；重新分析产生新会话后由前端失效重取。
#[tauri::command]
pub async fn operator_filter_options(
    session_id: String,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::FilterOptions, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::query_filter_options(&db_path)
}

/// 在现有分析库上重跑规则路由（统计页「更改规则」热重算，不重新解析 EVTX）。
#[tauri::command]
pub async fn operator_reapply_rules(
    session_id: String,
    rules_paths: Vec<String>,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::ScenarioRebuildReport, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::reapply_rules(&db_path, &rules_paths)
}

/// List scenario tables (rule-routed hits) in an EVTX analysis session.
#[tauri::command]
pub async fn operator_scenario_tables(
    session_id: String,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<Vec<crate::application::evtx_analysis::ScenarioTableInfo>, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::query_scenario_tables(&db_path)
}

/// Fetch rows of one scenario table (dynamic columns) from a session.
#[tauri::command]
pub async fn operator_scenario_data(
    session_id: String,
    table: String,
    limit: Option<usize>,
    manager: tauri::State<'_, OperatorManager>,
) -> Result<crate::application::evtx_analysis::ScenarioData, String> {
    let db_path = {
        let sessions = lock_expect(&manager.sessions, "OperatorManager 的会话表");
        sessions
            .get(&session_id)
            .map(|s| s.db_path.clone())
            .ok_or_else(|| format!("会话不存在: {}", session_id))?
    };

    crate::application::evtx_analysis::query_scenario_data(
        &db_path,
        &table,
        limit.unwrap_or(200),
    )
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::operators::CsvOperator;

    /// Temp dir holding a CSV fixture for manager-level session tests.
    struct TestDir {
        dir: std::path::PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "op_mgr_test_{}_{}_{}",
                tag,
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestDir { dir }
        }

        fn csv_input(&self, name: &str) -> OperatorInput {
            let path = self.dir.join(name);
            std::fs::write(&path, "name,age\nAlice,30\nBob,25\n").unwrap();
            OperatorInput {
                path: path.to_string_lossy().to_string(),
                report_root: self.dir.to_string_lossy().to_string(),
                encoding_override: None,
            }
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn progress_cb(_: ProgressEvent) {}

    fn empty_params() -> QueryParams {
        QueryParams {
            offset: 0,
            limit: 10,
            sort: None,
            filter: None,
            search: None,
        }
    }

    fn manager_with_csv() -> OperatorManager {
        OperatorManager::new(OperatorRegistry::new().register(CsvOperator::new()))
    }

    #[test]
    fn close_session_releases_session_and_reload_gets_new_id() {
        let dir = TestDir::new("close");
        let manager = manager_with_csv();
        let input = dir.csv_input("test.csv");

        // Build a real operator session, then register it with the manager.
        let op = manager.registry.find_by_id("csv-table").unwrap();
        let first = op.load(&input, &progress_cb).unwrap();
        lock_expect(&manager.sessions, "OperatorManager 的会话表").insert(
            first.session_id.clone(),
            SessionInfo {
                operator_id: "csv-table".to_string(),
                db_path: first.db_path.clone(),
            },
        );

        assert!(
            manager.close_session(&first.session_id).unwrap(),
            "已登记会话 close 应返回 true"
        );
        assert!(
            !lock_expect(&manager.sessions, "OperatorManager 的会话表").contains_key(&first.session_id),
            "close 后 manager.sessions 应移除该会话"
        );
        assert!(
            op.query(&first.session_id, &empty_params()).is_err(),
            "close 后旧会话查询应报 SessionNotFound"
        );

        let second = op.load(&input, &progress_cb).unwrap();
        assert_ne!(
            first.session_id, second.session_id,
            "close 后同 key 再 load 应产生新 session_id"
        );
    }

    #[test]
    fn close_unknown_session_returns_false() {
        let manager = manager_with_csv();
        assert!(!manager.close_session("no-such-session").unwrap());
    }
}
