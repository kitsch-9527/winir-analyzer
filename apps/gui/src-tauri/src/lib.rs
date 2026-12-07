mod cli;
mod domain;
mod application;

pub use hotech_log_summary as log_summary;

// Re-exports for CLI tools
pub use domain::SortDir;

use std::sync::Mutex;

/// 由命令行 `--path` / `-p` / 首个路径参数填入，前端启动时 `take` 一次后清空。
struct LaunchArchiveOption(Mutex<Option<String>>);

#[tauri::command]
fn take_startup_archive_path(state: tauri::State<LaunchArchiveOption>) -> Option<String> {
    state
        .0
        .lock()
        .ok()
        .and_then(|mut g| g.take())
}

/// 本进程是否以提升权限（管理员）运行。
///
/// **为什么前端需要知道**：Windows 的 UIPI 会拦掉「低完整性 → 高完整性」的窗口消息，而拖放正是
/// 靠窗口消息实现的。于是以管理员启动时，从资源管理器往本窗口拖文件会**全程显示禁止光标**
/// （🚫），且**一个 drop 事件都不会送达**——DOM 的 `drop` 与 Tauri 原生
/// `onDragDropEvent` 都一样，前端无从分辨"用户没拖"和"被系统拦了"。
///
/// 微软的结论：`The bottom line is that drag and drop from Windows Explorer will not work if
/// your application is elevated`，并明确**不建议**用 `ChangeWindowMessageFilterEx` 去放开
/// （拖放用的那几个消息本身不安全）。所以本仓的做法是：**检测并明说**，引导用户改用
/// 「选择文件 / 目录」或以普通权限重启，而不是静默无响应。
/// 出处：https://learn.microsoft.com/en-us/archive/blogs/patricka/q-why-doesnt-drag-and-drop-work-when-my-application-is-running-elevated-a-mandatory-integrity-control-and-uipi
#[tauri::command]
fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        // SAFETY: 全部是 Win32 只读令牌查询；token 由本函数创建并必定 CloseHandle。
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut returned = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                std::ptr::addr_of_mut!(elevation).cast(),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut returned,
            );
            CloseHandle(token);
            ok != 0 && elevation.TokenIsElevated != 0
        }
    }
    // 非 Windows 没有 UIPI 这回事（拖放不靠窗口消息跨完整性传递）。
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
mod host_env_tests {
    use super::is_elevated;

    /// 只断言「可调用且稳定」：具体值是环境相关的——本机的开发终端常常本身就是管理员
    /// （子进程继承提升令牌），GitHub Actions 的 runner 则是非提升。
    #[test]
    fn is_elevated_is_stable() {
        assert_eq!(is_elevated(), is_elevated());
    }
}

// ---- App entry ----

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Build operator registry
    let operator_registry = hotech_operator_sdk::OperatorRegistry::new()
        .register(application::operators::CsvOperator::new())
        .register(application::operators::JsonOperator::new())
        .register(application::operators::TextOperator::new())
        .register(application::operators::RegOperator::new())
        .register(application::operators::EvtxOperator::new());
    let operator_manager = application::operator_manager::OperatorManager::new(operator_registry);

    let launch_archive = LaunchArchiveOption(Mutex::new(
        cli::parse_launch_archive_from_args(),
    ));
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(launch_archive)
        .manage(operator_manager)
        .invoke_handler(tauri::generate_handler![
            // New operator system commands
            application::operator_manager::operator_load_file,
            application::operator_manager::operator_query,
            application::operator_manager::operator_meta,
            application::operator_manager::operator_search,
            application::operator_manager::operator_cancel_search,
            application::operator_manager::operator_tree_query,
            application::operator_manager::operator_query_events,
            application::operator_manager::operator_event_detail,
            application::operator_manager::operator_event_stats,
            application::operator_manager::operator_filter_options,
            application::operator_manager::operator_reapply_rules,
            application::operator_manager::operator_scenario_tables,
            application::operator_manager::operator_scenario_data,
            // Legacy commands（2026-10-02 收口：decompress_file/summarize_logs/sumsha1_from_file/
            // peek_report/get_report/read_source_file/operator_close_session/operator_list
            // 零前端调用已删，见 docs/execution/reports/task-17-report.md；
            // get_report 保留为 get_manifest 的内部回退函数，不再注册）
            take_startup_archive_path,
            is_elevated,
            application::manifest_service::get_manifest,
            application::process_evidence_service::load_process_evidence,
            application::archive_service::load_archive,
            application::evtx_analysis::scan_evtx_channels,
            application::evtx_analysis::list_rules,
            application::evtx_analysis::parse_evtx_file,
            application::sqlite_store::load_sqlite_db,
            application::sqlite_store::query_sqlite_table,
            application::sqlite_store::query_sqlite_table_paginated,
            application::sqlite_store::execute_sqlite_query,
            application::sqlite_store::load_sqlite_db_info,
            application::sqlite_store::load_sqlite_column_stats,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// ---- ts-rs type export (optional, for frontend type sync) ----

/// Export Rust struct types as TypeScript interfaces.
/// Run `cargo test export_ts_types` to regenerate.
#[cfg(test)]
mod export_ts_types {
    use crate::domain::reg::{RegNode, RegValue, RegValueType};
    use crate::domain::process_evidence::{ProcessEvidence, ProcessRow};
    use crate::domain::report::{FileMeta, Report, ReportSource, ReportSummary};
    use crate::domain::table_types::{CellValue, ColumnDef, ColumnType, TableData};
    use crate::domain::text::{AnchoredIndex, SparseAnchor, TextLinesPayload, TextMatch, TextMeta, TextSearchResult};
    use crate::application::sqlite_store::{SqliteColumnInfo, SqliteColumnStat, SqliteDbInfo, SqliteFilter, SqliteQueryResult, SqliteSort, SqliteTableInfo};
    use crate::domain::sqlite_value::SqliteCell;
    use crate::application::evtx_analysis::{EventsQuery, EventsFilters, EventSummary, EventsResult, EventDetail, EventDataFieldFilter, FilterOption, FilterOptions, ScenarioRebuildReport, RuleInfo, ParseProgress, AnalysisMeta, EventStats, StatEntry, EventIdStat, HourlyStat, ScenarioTableInfo, ScenarioData};
    use std::collections::BTreeSet;
    use std::path::Path;
    use std::sync::Mutex;
    use ts_rs::TS;

    const OUT_DIR: &str = "../src/lib/generated";

    /// 本次 `export_types` 实际导出的 **Rust 类型名**（`write_ts` 逐次登记）。
    /// 文件名与类型名不一定相同（如 `Report` → `report.ts`），故登记 `type_name`。
    static EXPORTED_TYPES: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

    fn write_ts<T: TS + 'static>(name: &str, cfg: &ts_rs::Config) {
        EXPORTED_TYPES
            .lock()
            .unwrap()
            .push(std::any::type_name::<T>().rsplit("::").next().unwrap_or_default());

        let out_dir = Path::new(OUT_DIR);
        std::fs::create_dir_all(out_dir).unwrap();
        let content = T::export_to_string(cfg).unwrap_or_else(|e| panic!("export {}: {}", name, e));
        let out = out_dir.join(name.to_owned() + ".ts");
        std::fs::write(&out, content).unwrap();
        eprintln!("  wrote {}", out.display());
    }

    // ── C6 完备性门禁（评审 H4）──
    // 不变量：「源文本里每个带 TS derive 的类型，都出现在上面的导出清单里」。
    // 给 struct 加 `#[derive(TS)]` 既不会自动进清单，也不会有别的测试失败——原先只能靠自觉。
    // 这里用「读源文本」的手法把它变成红灯（源文本里没有等价的类型清单可解析，
    // 故不采用 check.rs 于 2026-09-18 改用的 renderers.json 解析法）。

    /// 文本里是否出现独立的 `TS` 标识符（避开 `TSX` / `ts_rs` / `#[ts(export)]` 之类）。
    fn mentions_ts(text: &str) -> bool {
        text.split(|c: char| !(c.is_alphanumeric() || c == '_'))
            .any(|token| token == "TS")
    }

    /// 从一行里取 `struct` / `enum` 的名字；属性行与注释行返回 `None`。
    fn struct_or_enum_name(line: &str) -> Option<&str> {
        if line.starts_with('#') || line.starts_with("//") {
            return None;
        }
        let (idx, kw_len) = ["struct ", "enum "]
            .iter()
            .filter_map(|kw| line.find(kw).map(|i| (i, kw.len())))
            .min_by_key(|(i, _)| *i)?;
        let after = &line[idx + kw_len..];
        let len = after
            .char_indices()
            .take_while(|(_, c)| c.is_alphanumeric() || *c == '_')
            .count();
        if len == 0 {
            None
        } else {
            Some(&after[..len])
        }
    }

    /// 递归扫描目录下的 `.rs` 源文本，收集带 `TS` derive 的类型名。
    fn scan_ts_types(dir: &Path, found: &mut BTreeSet<String>) {
        let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("read_dir {}: {}", dir.display(), e));
        for entry in entries {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                scan_ts_types(&path, found);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let src = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {}", path.display(), e));

            // 逐行状态机：命中 `#[derive(… TS …)]`（可跨行）后，取紧随其后的第一个 struct/enum 名。
            let mut in_derive = false;
            let mut pending = false;
            for line in src.lines() {
                let trimmed = line.trim_start();
                if in_derive {
                    pending |= mentions_ts(trimmed);
                    if trimmed.contains(")]") {
                        in_derive = false;
                    }
                    continue;
                }
                if trimmed.starts_with("#[derive(") {
                    pending |= mentions_ts(trimmed);
                    in_derive = !trimmed.contains(")]");
                    continue;
                }
                if pending {
                    if let Some(name) = struct_or_enum_name(trimmed) {
                        found.insert(name.to_string());
                        pending = false;
                    }
                }
            }
        }
    }

    /// 断言导出清单对源文本完备（差集非空 → panic，并列出漏掉的类型）。
    fn assert_export_list_is_complete() {
        let mut found = BTreeSet::new();
        scan_ts_types(Path::new("src"), &mut found);

        let exported: BTreeSet<String> = EXPORTED_TYPES
            .lock()
            .unwrap()
            .iter()
            .map(|name| (*name).to_string())
            .collect();

        let missing: Vec<&String> = found.difference(&exported).collect();
        assert!(
            missing.is_empty(),
            "以下类型带 TS derive，但未在 export_types 的清单里导出：{:?}\n\
             → 给类型加 #[derive(TS)] 后必须同步补一行 write_ts::<T>(…)。",
            missing
        );
    }

    #[test]
    fn export_types() {
        crate::application::lock::lock_expect(&EXPORTED_TYPES, "C6 导出清单").clear();
        let cfg = &Default::default();
        write_ts::<Report>("report", cfg);
        write_ts::<ReportSummary>("ReportSummary", cfg);
        write_ts::<ReportSource>("ReportSource", cfg);
        write_ts::<FileMeta>("FileMeta", cfg);
        write_ts::<ProcessRow>("ProcessRow", cfg);
        write_ts::<ProcessEvidence>("ProcessEvidence", cfg);
        write_ts::<TableData>("TableData", cfg);
        write_ts::<ColumnDef>("ColumnDef", cfg);
        write_ts::<ColumnType>("ColumnType", cfg);
        write_ts::<CellValue>("CellValue", cfg);
        write_ts::<RegNode>("RegNode", cfg);
        write_ts::<RegValue>("RegValue", cfg);
        write_ts::<RegValueType>("RegValueType", cfg);
        write_ts::<TextMeta>("TextMeta", cfg);
        write_ts::<TextMatch>("TextMatch", cfg);
        write_ts::<TextSearchResult>("TextSearchResult", cfg);
        write_ts::<TextLinesPayload>("TextLinesPayload", cfg);
        write_ts::<SparseAnchor>("SparseAnchor", cfg);
        write_ts::<AnchoredIndex>("AnchoredIndex", cfg);
        write_ts::<SqliteTableInfo>("SqliteTableInfo", cfg);
        write_ts::<SqliteColumnInfo>("SqliteColumnInfo", cfg);
        write_ts::<SqliteQueryResult>("SqliteQueryResult", cfg);
        write_ts::<SqliteSort>("SqliteSort", cfg);
        write_ts::<SqliteFilter>("SqliteFilter", cfg);
    write_ts::<SqliteCell>("SqliteCell", cfg);
    write_ts::<SqliteDbInfo>("SqliteDbInfo", cfg);
    write_ts::<SqliteColumnStat>("SqliteColumnStat", cfg);
        write_ts::<EventsQuery>("EventsQuery", cfg);
        write_ts::<EventsFilters>("EventsFilters", cfg);
        write_ts::<EventSummary>("EventSummary", cfg);
        write_ts::<EventsResult>("EventsResult", cfg);
        write_ts::<EventDetail>("EventDetail", cfg);
        write_ts::<FilterOption>("FilterOption", cfg);
        write_ts::<FilterOptions>("FilterOptions", cfg);
        write_ts::<ScenarioRebuildReport>("ScenarioRebuildReport", cfg);
        write_ts::<EventDataFieldFilter>("EventDataFieldFilter", cfg);
        write_ts::<RuleInfo>("RuleInfo", cfg);
        write_ts::<ParseProgress>("ParseProgress", cfg);
        write_ts::<AnalysisMeta>("AnalysisMeta", cfg);
        write_ts::<EventStats>("EventStats", cfg);
        write_ts::<StatEntry>("StatEntry", cfg);
        write_ts::<EventIdStat>("EventIdStat", cfg);
        write_ts::<HourlyStat>("HourlyStat", cfg);
        write_ts::<ScenarioTableInfo>("ScenarioTableInfo", cfg);
        write_ts::<ScenarioData>("ScenarioData", cfg);
        eprintln!("  all types exported to {}", OUT_DIR);

        // 清单写完后立刻校验完备性：漏掉一个就红（H4）
        assert_export_list_is_complete();
    }
}
