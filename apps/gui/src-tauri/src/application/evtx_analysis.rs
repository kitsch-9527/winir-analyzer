use std::sync::Arc;

use evtx_tools_core::parser;
use evtx_tools_core::pipeline::{self, PipelineConfig};
use evtx_tools_core::routing::{Rule, SceneRouter};
use evtx_tools_core::{ParsedEvent};
use evtx_tools_core::storage::sqlite::{
    ensure_scenario_table, insert_scenario_event, EVENT_DATA_INDEXED_FIELDS,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use tauri::Emitter;

/// A rule parsed from a YAML file describing how to analyse an EVTX.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RuleInfo {
    pub name: String,
    pub table: String,
    pub channels: Vec<String>,
    pub event_ids: Vec<u32>,
    pub file_path: String,
}

/// Scan an .evtx file and return all unique channel names found.
///
/// `limit` 限制扫描的记录条数(选择器场景传 ~1000 即可:通道高度重复,
/// 首千条足够做规则预勾选匹配;None = 全量)。大文件全量解析可能耗时数分钟。
#[tauri::command]
pub fn scan_evtx_channels(path: String, limit: Option<usize>) -> Result<Vec<String>, String> {
    let mut p = parser::open_evtx(&path, 0).map_err(|e| format!("打开 EVTX 失败: {}", e))?;
    let limit = limit.unwrap_or(usize::MAX);

    let mut channels: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut scanned = 0usize;
    for result in parser::iter_raw_json_values(&mut p) {
        if let Ok((value, _)) = result {
            if let Some(ch) = extract_channel(&value) {
                channels.insert(ch);
            }
        } // 坏记录跳过
        scanned += 1;
        if scanned >= limit {
            break;
        }
    }

    Ok(channels.into_iter().collect())
}

/// 从原始事件 JSON 提取 `Event/System/Channel`(兼容 0.8/0.12 两种形态)。
fn extract_channel(value: &serde_json::Value) -> Option<String> {
    let channel = value
        .get("Event")
        .and_then(|e| e.get("System"))
        .and_then(|s| s.get("Channel"))?;
    match channel {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Object(obj) => obj
            .get("$")
            .or_else(|| obj.get("#text"))
            .and_then(|v| v.as_str().map(String::from)),
        _ => None,
    }
}

/// List rule definitions from YAML files in the given directory.
#[tauri::command]
pub fn list_rules(rules_dir: String) -> Result<Vec<RuleInfo>, String> {
    let dir = std::path::Path::new(&rules_dir);
    if !dir.is_dir() {
        return Err(format!("规则目录不存在: {}", rules_dir));
    }

    let mut rules: Vec<RuleInfo> = Vec::new();

    let entries = std::fs::read_dir(dir).map_err(|e| format!("读取目录失败: {}", e))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("读取条目失败: {}", e))?;
        let path = entry.path();
        let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
        if ext != "yaml" && ext != "yml" {
            continue;
        }
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("跳过无法读取的文件 {}: {}", path.display(), e);
                continue;
            }
        };
        // 用上游 Rule 结构解析——list 阶段就暴露「解析期会失败」的规则,
        // 与 parse 侧 load_rules 同一解析口径。
        match serde_yaml::from_str::<Rule>(&content) {
            Ok(rule) => {
                rules.push(RuleInfo {
                    name: rule.name,
                    table: rule.table,
                    channels: rule.filter.channels.unwrap_or_default(),
                    event_ids: rule.filter.event_ids.unwrap_or_default(),
                    file_path: path.to_string_lossy().to_string(),
                });
            }
            Err(e) => {
                eprintln!("跳过无法解析的规则 YAML {}: {}", path.display(), e);
                continue;
            }
        }
    }

    Ok(rules)
}

// ---------------------------------------------------------------------------
// Phase 3/4: Parse EVTX with progress + SQLite output
// ---------------------------------------------------------------------------

/// 解析进度回调:`(phase, current, total)`,phase 取值见 [`ParseProgress`] 文档。
pub type ParseProgressCallback = Arc<dyn Fn(&str, usize, usize) + Send + Sync>;

/// 进度心跳:每 `interval` 重发一次最近进度状态,覆盖解析管线中的天然静默窗口
/// (v9 消息库冷缓存加载可达 40-90s;统计/finalize 阶段同样无事件)。
/// `parsing_seen` 为 false 时发 `"preparing"`,为 true 时按 `last_processed`
/// 发 `"parsing"`(与最后一条真实事件完全同态,前端展示不跳变);`stop` 置位
/// 后线程尽快退出。失败仅返回 Err(心跳是尽力而为,不阻塞解析)。
fn spawn_progress_heartbeat(
    progress_cb: ParseProgressCallback,
    parsing_seen: Arc<std::sync::atomic::AtomicBool>,
    last_processed: Arc<std::sync::atomic::AtomicU64>,
    stop: Arc<std::sync::atomic::AtomicBool>,
    interval: std::time::Duration,
) -> std::io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("evtx-progress-heartbeat".into())
        .spawn(move || {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                std::thread::sleep(interval);
                if stop.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                if parsing_seen.load(std::sync::atomic::Ordering::Relaxed) {
                    let n = last_processed.load(std::sync::atomic::Ordering::Relaxed);
                    progress_cb("parsing", n as usize, 0);
                } else {
                    progress_cb("preparing", 0, 0);
                }
            }
        })
}

/// Progress payload emitted during EVTX parsing.
///
/// `phase` 三个取值(前端按阶段展示):`"preparing"`(加载消息库/准备)、
/// `"parsing"`(解析中,total 恒 0,前端展示「已处理 N 条」+ 不定态进度条)与
/// **`"done"`(终态,current=total=实际写入数,前端以此触发完成进入表格——
/// 无计数遍的世界里 total>0 的推断式完成判定不再成立,必须显式发终态)**。
/// 任何阶段的事件都会重置前端的 30 秒超时守护。
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct ParseProgress {
    pub phase: String,
    pub current: usize,
    pub total: usize,
    pub percent: f64,
}

/// GUI 历史规则 YAML 没有 `columns` 字段,而上游场景表要求非空列清单——
/// 注入这组缺省列(表格 + 详情所需的 Essentials)。
const DEFAULT_RULE_COLUMNS: &[&str] = &[
    "event_record_id", "event_time", "provider_name", "event_id",
    "level", "level_name", "task_category", "user_name", "computer", "message",
];

/// 从 YAML 文件路径列表加载上游 `Rule`(解析期真正路由到场景表)。
fn load_rules(paths: &[String]) -> Result<Vec<Rule>, String> {
    let mut rules = Vec::new();
    for p in paths {
        let content = std::fs::read_to_string(p)
            .map_err(|e| format!("读取规则文件失败 {}: {}", p, e))?;
        let mut rule: Rule = serde_yaml::from_str(&content)
            .map_err(|e| format!("解析规则失败 {}: {}", p, e))?;
        if rule.columns.as_ref().is_none_or(|c| c.is_empty()) {
            rule.columns = Some(
                DEFAULT_RULE_COLUMNS
                    .iter()
                    .map(|s| s.to_string())
                    .collect(),
            );
        }
        rules.push(rule);
    }
    Ok(rules)
}

/// 读取消息库 schema_version(None = 缺元数据/打不开)。
fn msgdb_schema_version(db_path: &str) -> Option<u32> {
    let conn = rusqlite::Connection::open(db_path).ok()?;
    let v: String = conn
        .query_row(
            "SELECT value FROM metadata WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .ok()?;
    v.parse().ok()
}

/// v9 消息库预校验——上游 `MessageDb::open` 的报错是英文,这里给出中文引导(决策 D4)。
fn check_msgdb_schema(db_path: &str) -> Result<u32, String> {
    match msgdb_schema_version(db_path) {
        Some(9) => Ok(9),
        Some(v) => Err(format!(
            "消息库 schema_version={},本解析管线要求 v9 单文件消息库。\
             请用 msgdb-dump 在目标 Windows 机重新生成:\n  \
             msgdb-dump dump --out-dir ./msg_dbs/ --lang 1033,2052\n\
             (当前文件: {})",
            v, db_path
        )),
        None => Err(format!(
            "消息库缺少 schema_version 元数据,不是 v9 单文件消息库。\
             请用 msgdb-dump 在目标 Windows 机重新生成(当前文件: {})",
            db_path
        )),
    }
}

/// Write a report.json pointing to `events.db` with `render: "evtx-view"`.
///
/// The report matches the app's manifest-driven architecture so it can be
/// discovered by `get_manifest`.
fn write_evtx_report(
    output_dir: &str,
    evtx_path: &str,
    db_filename: &str,
    duration: f64,
    channel: &str,
    event_count: usize,
    rules_paths: &[String],
) -> Result<(), String> {
    let evtx_filename = std::path::Path::new(evtx_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown.evtx".to_string());

    let db_path = std::path::Path::new(output_dir).join(db_filename);

    // Extract rule names from file stems (e.g. "C:/rules/my_rule.yaml" -> "my_rule")
    let rules_used: Vec<String> = rules_paths
        .iter()
        .filter_map(|p| {
            std::path::Path::new(p)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
        })
        .collect();

    let report = serde_json::json!({
        "config_name": "evtx-analysis",
        "time": chrono::Local::now().to_rfc3339(),
        "total_seconds": duration,
        "summary": { "total": 1, "passed": 1, "failed": 0, "skipped": 0 },
        "sources": [{
            "path": db_filename,
            "module": "evtx-analysis",
            "label": evtx_filename,
            "render": "evtx-view",
            "badge": 0,
            "duration": duration,
            "summary": format!("{} · {} events", channel, event_count)
        }],
        "variables": {
            "db_path": db_path.to_string_lossy(),
            "evtx_path": evtx_path,
            "rules_used": rules_used
        }
    });

    // 命令边界纪律（规则 6）：Report 含 serde_json::Value，NaN 浮点等场景序列化会失败，
    // 必须走 Result 而不是 unwrap（unwrap 在这里等于把崩溃暴露给用户会话）。
    let report_json = serde_json::to_string_pretty(&report)
        .map_err(|e| format!("序列化 report.json 失败: {}", e))?;
    let report_path = std::path::Path::new(output_dir).join("report.json");
    std::fs::write(&report_path, report_json)
        .map_err(|e| format!("写入 report.json 失败: {}", e))?;

    Ok(())
}

/// Vendored evtx-tools-core 的上游基准(与 crates/evtx-tools-core/VENDORED.md 同步)。
const PIPELINE_REVISION: &str = "evtx-tools 9f204b46 (R43, 2026-10-02)";

/// Core parsing logic (no Tauri dependency).
///
/// 单遍结构:直接经 `evtx_tools_core::pipeline::run` 完成
/// 提取/消息渲染/批量落库/场景路由/统计——渲染语义与上游 CLI 完全一致
/// (对拍 45375/45375 = 100%,见 crates/evtx-tools-core/VENDORED.md)。
/// **性能优先(2026-10-03)**:不再做计数遍——它等价于一次全文件 JSON
/// 渲染,大文件下吃掉解析近半时间;进度改为「已处理 N 条」(total=0,
/// 无精确百分比),pipeline 返回的真实写入数照常进 report/AnalysisMeta。
/// `msg_db_path` 为 None 时进入降级模式(只解析不渲染消息);
/// 为 Some 时预校验 v9 并给出中文引导。
pub fn parse_evtx_to_db(
    evtx_path: &str,
    output_dir: &str,
    rules_paths: &[String],
    msg_db_path: Option<&str>,
    with_xml: bool,
    progress_cb: ParseProgressCallback,
) -> Result<usize, String> {
    let _timer = std::time::Instant::now();

    std::fs::create_dir_all(output_dir)
        .map_err(|e| format!("创建输出目录失败: {}", e))?;

    let rules = load_rules(rules_paths)?;

    // ── 消息库:v9 预校验(中文引导);None = 降级模式 ──
    if let Some(db_path) = msg_db_path {
        check_msgdb_schema(db_path)?;
    }

    let db_stem = std::path::Path::new(evtx_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "events".to_string());
    let db_filename = format!("{}.db", db_stem);
    let db_path = std::path::Path::new(output_dir).join(&db_filename);

    // 进度:pipeline 的 on_progress 在 writer 线程按批回调累计写入数;
    // 无计数分母,total 恒 0(前端走「已处理 N 条」展示)。
    let progress = progress_cb.clone();
    let parsing_seen = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let last_processed = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let seen = parsing_seen.clone();
    let last = last_processed.clone();
    let on_progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(move |processed: u64| {
        seen.store(true, std::sync::atomic::Ordering::Relaxed);
        last.store(processed, std::sync::atomic::Ordering::Relaxed);
        progress("parsing", processed as usize, 0);
    });

    // 心跳:消息库加载(v9 冷缓存 40-90s)与统计/finalize 都是天然静默窗口,
    // 每 10s 重发一次最近状态,把前端「距上一事件 30s」守护的间隔永远压在 10s 内;
    // 首个解析事件后按其最新状态续发(覆盖 finalize 窗口),管线结束后停止。
    let hb_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let hb = spawn_progress_heartbeat(
        progress_cb.clone(),
        parsing_seen,
        last_processed,
        hb_stop.clone(),
        std::time::Duration::from_secs(10),
    )
    .ok();

    let config = PipelineConfig {
        input_path: evtx_path.to_string(),
        target_lang: "zh-CN".to_string(),
        // R39 实测甜点 4：0(全核)使 crate 解压池×rayon 池过订阅，12 核反而慢 12%
        threads: 4,
        with_xml, // D3/T4.3:选择器开关控制(默认关,需二次解析成本约翻倍,换 raw_xml 列)
        shard: 0,
        batch_size: 0, // core 默认 20_000
        msg_db_path: msg_db_path.map(|s| s.to_string()),
        output_db_path: Some(db_path.to_string_lossy().to_string()),
        output_csv_path: None,
        write_stats: true, // stat_* 表落库(展示侧后续消费)
        // R47：解析期只建核心索引（record_id/event_time，首屏分页所需），
        // 扩展索引（user_name 等 9 个，203 万行实测 ~32s on HDD）延迟到
        // ensure_event_data_columns 首查补建——不再卡在 finalize。
        defer_indexes: true,
        router: SceneRouter::new(rules),
        on_progress: Some(on_progress),
        cancel: None, // 取消 UI 属后续阶段;管线已支持(Arc<AtomicBool>)
    };
    let result = pipeline::run(config);
    hb_stop.store(true, std::sync::atomic::Ordering::Relaxed);
    if let Some(hb) = hb {
        let _ = hb.join();
    }
    let result = result?;
    let duration = _timer.elapsed().as_secs_f64();

    // 通道:从产物 DB 查询(report 摘要沿用「channel · N events」形态)
    let channel = query_evtx_channels(&db_path.to_string_lossy())
        .ok()
        .and_then(|ch| ch.into_iter().next())
        .unwrap_or_else(|| "unknown".to_string());

    write_evtx_report(
        output_dir,
        evtx_path,
        &db_filename,
        duration,
        &channel,
        result.total_events as usize,
        rules_paths,
    )?;

    Ok(result.total_events as usize)
}

/// Parse an EVTX file with progress events and write results to `output_dir`.
///
/// Runs the parse on a blocking thread (via `spawn_blocking`) so progress
/// events can be forwarded to the frontend via `app_handle.emit` without
/// blocking the main thread.  (Tauri v2 sync commands block IPC → events
/// are queued until the command returns, so the command MUST be async.)
#[tauri::command]
pub async fn parse_evtx_file(
    app_handle: tauri::AppHandle,
    evtx_path: String,
    rules_paths: Vec<String>,
    msg_db_path: String,
    output_dir: String,
    source_path: String,
    with_xml: bool,
) -> Result<String, String> {
    use std::io::Write;

    // preparing 阶段事件:让前端立即进入「准备中」并重置 30s 超时守护——
    // v9 消息库冷缓存加载可能在首条解析进度前静默数十秒。
    let _ = app_handle.emit(
        "parse-progress",
        &ParseProgress {
            phase: "preparing".to_string(),
            current: 0,
            total: 0,
            percent: 0.0,
        },
    );

    let _ = std::fs::create_dir_all(&output_dir);
    let log_path = std::path::Path::new(&output_dir).join("parse_debug.log");

    // Write initial log entries (scope closes the file before spawn_blocking
    // to avoid a Windows sharing violation when spawn_blocking re-opens it).
    {
        let mut log = std::fs::File::create(&log_path)
            .map_err(|e| format!("创建日志文件失败: {}", e))?;
        writeln!(log, "=== EVTX Parse Debug Log ===").ok();
        writeln!(log, "evtx_path: {}", evtx_path).ok();
        writeln!(log, "output_dir: {}", output_dir).ok();
        writeln!(log, "source_path: {}", source_path).ok();
        writeln!(log, "rules_paths: {:?}", rules_paths).ok();
        writeln!(log, "msg_db_path: {}", msg_db_path).ok();
        writeln!(log, "EVTX exists: {}", std::path::Path::new(&evtx_path).exists()).ok();
        writeln!(log, "EVTX size: {} bytes", std::fs::metadata(&evtx_path).map(|m| m.len()).unwrap_or(0)).ok();
        writeln!(log, "starting parse_evtx_to_db on blocking thread...").ok();
    }

    let evtx = evtx_path.clone();
    let out = output_dir.clone();
    let rules = rules_paths.clone();
    let app = app_handle.clone();
    let log_for_thread = log_path.clone();
    let msg_db_for_thread = msg_db_path.clone();

    // Run parsing on a blocking thread pool so the main thread is free to
    // dispatch progress events to the webview.  `app_handle.emit` is called
    // from the blocking thread and events reach the frontend immediately
    // because the main thread is NOT blocked by a sync command.
    let result = tauri::async_runtime::spawn_blocking(move || {
        // 进度回调从 pipeline 的 writer 线程触发(可能多线程并发),日志句柄加锁;
        // emit 走 AppHandle(Send+Sync),事件即时到达前端(命令是 async,不阻塞 IPC)。
        let log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_for_thread)
            .ok();
        let log = std::sync::Mutex::new(log);
        let pcb: ParseProgressCallback = Arc::new(
            move |phase: &str, current: usize, total: usize| {
                let percent = if phase == "parsing" && total > 0 {
                    current as f64 / total as f64 * 100.0
                } else {
                    0.0
                };
                if let Ok(mut guard) = log.lock() {
                    if let Some(ref mut f) = *guard {
                        let _ = writeln!(f, "progress[{phase}]: {current}/{} ({:.1}%)", total,
                            percent);
                    }
                }
                let _ = app.emit(
                    "parse-progress",
                    &ParseProgress {
                        phase: phase.to_string(),
                        current,
                        total,
                        percent,
                    },
                );
            },
        );
        let msg_db_ref: Option<&str> = if msg_db_for_thread.is_empty() {
            None
        } else {
            Some(&msg_db_for_thread)
        };
        parse_evtx_to_db(&evtx, &out, &rules, msg_db_ref, with_xml, pcb)
    })
    .await
    .map_err(|_| "解析线程异常".to_string())?;

    // Write completion status to the log
    {
        let mut log_file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .ok();
        if let Some(ref mut log) = log_file {
            match &result {
                Ok(n) => writeln!(log, "parse completed successfully: {n} events").ok(),
                Err(e) => writeln!(log, "parse FAILED: {}", e).ok(),
            };
        }
    }

    if result.is_ok() {
        write_analysis_json(&output_dir, &evtx_path, &source_path, &msg_db_path, &rules_paths);
    }

    let total_written = result?;

    // 终态事件:无计数遍后 total 恒 0,前端的完成判定必须认显式 done
    // (current=total=真实写入数)。在命令返回前发出——invoke 的兜底完成路径
    // 只在事件丢失时才生效。
    let _ = app_handle.emit(
        "parse-progress",
        &ParseProgress {
            phase: "done".to_string(),
            current: total_written,
            total: total_written,
            percent: 100.0,
        },
    );
    Ok(output_dir)
}

/// Query distinct channels from an EVTX analysis database.
fn query_evtx_channels(db_path: &str) -> Result<Vec<String>, String> {
    let conn = rusqlite::Connection::open(db_path)
        .map_err(|e| format!("打开 DB 失败: {}", e))?;
    let mut stmt = conn.prepare("SELECT DISTINCT channel FROM events WHERE channel IS NOT NULL")
        .map_err(|e| format!("查询准备失败: {}", e))?;
    let channels = stmt.query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("查询执行失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    Ok(channels)
}

/// Write analysis.json in the output directory with metadata about the parse.
fn write_analysis_json(
    output_dir: &str,
    evtx_path: &str,
    source_path: &str,
    messages_db: &str,
    rules_paths: &[String],
) {
    use std::io::Write;
    let evtx_file = std::path::Path::new(evtx_path)
        .file_name().map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown.evtx".to_string());
    let db_stem = std::path::Path::new(evtx_path)
        .file_stem().map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "events".to_string());
    let db_file = format!("{}.db", db_stem);

    // Read event count & duration from report.json
    let report_path = std::path::Path::new(output_dir).join("report.json");
    let mut total_events = 0usize;
    let mut duration_secs = 0.0f64;
    if let Ok(content) = std::fs::read_to_string(&report_path) {
        if let Ok(report) = serde_json::from_str::<serde_json::Value>(&content) {
            if let Some(src) = report["sources"].as_array().and_then(|a| a.first()) {
                duration_secs = src["duration"].as_f64().unwrap_or(0.0);
                // Parse "Application · 13047 events" format
                if let Some(summary) = src["summary"].as_str() {
                    if let Some(count_str) = summary.split('·').nth(1)
                        .and_then(|p| p.trim().split(' ').next())
                    {
                        total_events = count_str.parse().unwrap_or(0);
                    }
                }
            }
        }
    }

    // Query channels from the DB
    let db_path = std::path::Path::new(output_dir).join(&db_file);
    let channels = query_evtx_channels(&db_path.to_string_lossy()).unwrap_or_default();

    let meta = AnalysisMeta {
        version: 1,
        source_path: source_path.to_string(),
        evtx_file,
        db_file,
        parsed_at: chrono::Local::now().to_rfc3339(),
        total_events,
        channels,
        messages_db: messages_db.to_string(),
        rules: rules_paths.iter().filter_map(|p| {
            std::path::Path::new(p).file_stem()
                .map(|s| s.to_string_lossy().to_string())
        }).collect(),
        duration_secs,
        pipeline_revision: PIPELINE_REVISION.to_string(),
        msgdb_schema: if messages_db.is_empty() {
            None
        } else {
            msgdb_schema_version(messages_db)
        },
    };

    let analysis_path = std::path::Path::new(output_dir).join("analysis.json");
    if let Ok(json) = serde_json::to_string_pretty(&meta) {
        let mut file = std::fs::File::create(&analysis_path).ok();
        if let Some(ref mut f) = file {
            let _ = f.write_all(json.as_bytes());
        }
    }
}

/// Metadata for a completed EVTX analysis, stored in `analysis.json`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnalysisMeta {
    pub version: u32,
    /// Relative path of the EVTX within the original report (e.g. "EventLogs/setup.evtx").
    pub source_path: String,
    /// Bare EVTX filename.
    pub evtx_file: String,
    /// DB filename within the analysis folder.
    pub db_file: String,
    pub parsed_at: String,
    pub total_events: usize,
    pub channels: Vec<String>,
    pub messages_db: String,
    pub rules: Vec<String>,
    pub duration_secs: f64,
    /// vendored evtx-tools-core 的上游基准(与 crates/evtx-tools-core/VENDORED.md 同步)
    #[serde(default)]
    pub pipeline_revision: String,
    /// 消息库 schema_version(None = 未使用消息库/降级模式)
    #[serde(default)]
    pub msgdb_schema: Option<u32>,
}

/// Check if a previous analysis exists for the given EVTX file.
///
/// Looks for `<evtx_dir>/<stem>.evtx-analysis/analysis.json`.
/// Returns `None` if no analysis exists (first-time parse).
pub fn check_evtx_analysis(evtx_path: String) -> Option<AnalysisMeta> {
    let path = std::path::Path::new(&evtx_path);
    let parent = path.parent()?;
    let stem = path.file_stem()?;
    let analysis_dir = parent.join(format!("{}.evtx-analysis", stem.to_string_lossy()));
    let json_path = analysis_dir.join("analysis.json");
    let content = std::fs::read_to_string(json_path).ok()?;
    serde_json::from_str(&content).ok()
}

// ---------------------------------------------------------------------------
// Structured event queries for the new event viewer layout
// ---------------------------------------------------------------------------

/// Query parameters for the paginated events list.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventsQuery {
    pub db_path: String,
    pub offset: usize,
    pub limit: usize,
    pub sort_field: Option<String>,
    pub sort_order: Option<String>,
    pub filters: Option<EventsFilters>,
}

/// Filter criteria for the events list.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventsFilters {
    #[ts(optional)]
    pub search_text: Option<String>,
    /// "AND" or "OR" — how multiple terms in search_text are combined.
    #[ts(optional)]
    pub search_mode: Option<String>,
    /// Selected numeric level values (1=Critical, 2=Error, 3=Warning, 4=Information, 5=Verbose).
    #[ts(optional, type = "Array<number> | null")]
    pub levels: Option<Vec<i64>>,
    /// ISO‑format start timestamp (inclusive).
    #[ts(optional)]
    pub time_start: Option<String>,
    /// ISO‑format end timestamp (inclusive).
    #[ts(optional)]
    pub time_end: Option<String>,
    /// Win 风格事件 ID 语法原始串："1,3,5-99,-76"（负号 = 排除），由
    /// [`parse_event_id_spec`] 解析；空/空白表示不过滤。
    #[ts(optional)]
    pub event_ids: Option<String>,
    /// 事件日志（channel 列精确匹配）。
    #[ts(optional)]
    pub channel: Option<String>,
    /// 事件来源（provider_name 列精确匹配）。
    #[ts(optional)]
    pub provider: Option<String>,
    /// 任务类别（task_category 列精确匹配）。
    #[ts(optional)]
    pub task_category: Option<String>,
    /// 关键字（keywords_name 列精确匹配）。
    #[ts(optional)]
    pub keywords: Option<String>,
    /// 用户（user_name 列精确匹配）。
    #[ts(optional)]
    pub user_name: Option<String>,
    /// 计算机（computer 列精确匹配）。
    #[ts(optional)]
    pub computer: Option<String>,
    /// EventData 字段级筛选（EAV 通解）：对解析期物化的 `event_data_fields`
    /// 键值表做索引化查询，多组条件彼此 AND、组内 values OR。
    /// value_text 统一字符串化——数字 2 与字符串 "2" 同值，不赌存储编码。
    #[ts(optional)]
    pub event_data_fields: Option<Vec<EventDataFieldFilter>>,
}

/// 单个 EventData 字段的取值筛选（组内 OR）。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventDataFieldFilter {
    /// EventData 键名（如 "LogonType"）。
    pub field: String,
    /// 命中值集合（统一按文本比较）。
    pub values: Vec<String>,
}

/// One row in the event list table.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventSummary {
    #[ts(type = "number")]
    pub event_record_id: i64,
    #[serde(alias = "event_time")]
    pub timestamp: Option<String>,
    pub provider_name: Option<String>,
    #[ts(optional, type = "number | null")]
    pub event_id: Option<i64>,
    #[ts(optional, type = "number | null")]
    pub level: Option<i64>,
    pub level_name: Option<String>,
    pub task_category: Option<String>,
    pub message: Option<String>,
    /// 事件日志（channel 列）——列表信息列
    pub channel: Option<String>,
    /// 计算机——列表信息列
    pub computer: Option<String>,
    /// 用户——列表信息列
    pub user_name: Option<String>,
}

/// Paginated result of structured event queries.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventsResult {
    pub events: Vec<EventSummary>,
    pub total: usize,
}

/// Full detail for a single event (used in the bottom detail panel).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventDetail {
    #[ts(type = "number")]
    pub event_record_id: i64,
    #[serde(alias = "event_time")]
    pub timestamp: Option<String>,
    pub provider_name: Option<String>,
    pub provider_guid: Option<String>,
    #[ts(optional, type = "number | null")]
    pub event_id: Option<i64>,
    #[ts(optional, type = "number | null")]
    pub level: Option<i64>,
    pub level_name: Option<String>,
    pub severity: Option<String>,
    pub task_category: Option<String>,
    pub opcode: Option<String>,
    pub keywords: Option<String>,
    pub keywords_name: Option<String>,
    pub channel: Option<String>,
    pub computer: Option<String>,
    #[ts(optional, type = "number | null")]
    pub process_id: Option<i64>,
    #[ts(optional, type = "number | null")]
    pub thread_id: Option<i64>,
    pub user_name: Option<String>,
    pub user_sid: Option<String>,
    pub activity_id: Option<String>,
    pub related_activity_id: Option<String>,
    pub message: Option<String>,
    pub event_data: Option<String>,
    pub raw_xml: Option<String>,
}

/// Allowed column names for the `sort_field` parameter (SQL injection guard).
const ALLOWED_SORT_COLUMNS: &[&str] = &[
    "event_record_id", "event_time", "provider_name", "event_id",
    "level", "level_name", "task_category", "message", "sequence_number",
    "channel", "computer", "user_name",
];

fn validate_sort_column(name: &str) -> Result<(), String> {
    if ALLOWED_SORT_COLUMNS.contains(&name) {
        Ok(())
    } else {
        Err(format!("不允许的排序列: {}", name))
    }
}

// ---------------------------------------------------------------------------
// Event ID spec（Win 筛选器语法）
// ---------------------------------------------------------------------------

/// 解析后的 Win 风格事件 ID 筛选（"1,3,5-99,-76"）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EventIdSpec {
    pub include_ids: Vec<u32>,
    pub include_ranges: Vec<(u32, u32)>,
    pub exclude_ids: Vec<u32>,
    pub exclude_ranges: Vec<(u32, u32)>,
}

/// 单个 spec 允许的逗号分隔项上限（防病态 SQL）。
const EVENT_ID_SPEC_MAX_TERMS: usize = 128;

impl EventIdSpec {
    pub fn is_empty(&self) -> bool {
        self.include_ids.is_empty()
            && self.include_ranges.is_empty()
            && self.exclude_ids.is_empty()
            && self.exclude_ranges.is_empty()
    }
}

/// 解析 Win 筛选器风格的事件 ID 串：逗号分隔；`5-99` 为闭区间范围；
/// 首字符 `-` 前缀把该项（单值或范围）标记为排除，如 `-76`、`-5-99`。
/// 空 / 全空白输入 = 不过滤（返回空 spec，非错误）。
pub fn parse_event_id_spec(input: &str) -> Result<EventIdSpec, String> {
    let mut spec = EventIdSpec::default();
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(spec);
    }

    let terms: Vec<&str> = trimmed.split(',').collect();
    if terms.len() > EVENT_ID_SPEC_MAX_TERMS {
        return Err(format!(
            "事件 ID 条件过多（最多 {} 项）",
            EVENT_ID_SPEC_MAX_TERMS
        ));
    }

    for term in terms {
        let t = term.trim();
        if t.is_empty() {
            return Err("存在空的 ID 项（检查多余逗号）".to_string());
        }
        let (excluded, body) = match t.strip_prefix('-') {
            Some(rest) => (true, rest.trim()),
            None => (false, t),
        };
        if body.is_empty() {
            return Err(format!("无法解析的 ID 项: {t}"));
        }
        let (lo_s, hi_s) = match body.split_once('-') {
            Some((a, b)) => (a.trim(), Some(b.trim())),
            None => (body, None),
        };
        let lo: u32 = lo_s.parse().map_err(|_| format!("无法解析的 ID: {lo_s}"))?;
        let hi = match hi_s {
            Some("") => {
                return Err(format!("无法解析的范围: {t}（范围两端必填）"))
            }
            Some(h) => h.parse::<u32>().map_err(|_| format!("无法解析的 ID: {h}"))?,
            None => lo,
        };
        if lo > hi {
            return Err(format!("ID 范围倒序: {t}（应为 小-大）"));
        }
        match (excluded, hi_s.is_some()) {
            (true, true) => spec.exclude_ranges.push((lo, hi)),
            (true, false) => spec.exclude_ids.push(lo),
            (false, true) => spec.include_ranges.push((lo, hi)),
            (false, false) => spec.include_ids.push(lo),
        }
    }
    Ok(spec)
}

/// 把一组 ID（单值 IN + 范围 BETWEEN）生成 OR 组合子句；两组皆空返回 None。
/// 参数一律占位符化（无注入面）。
fn event_id_group_sql(
    ids: &[u32],
    ranges: &[(u32, u32)],
    params: &mut Vec<Box<dyn rusqlite::types::ToSql>>,
) -> Option<String> {
    if ids.is_empty() && ranges.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    if !ids.is_empty() {
        let placeholders = ids.iter().map(|_| "?".to_string()).collect::<Vec<_>>();
        parts.push(format!("event_id IN ({})", placeholders.join(", ")));
        for id in ids {
            params.push(Box::new(*id as i64));
        }
    }
    for (lo, hi) in ranges {
        parts.push("(event_id BETWEEN ? AND ?)".to_string());
        params.push(Box::new(*lo as i64));
        params.push(Box::new(*hi as i64));
    }
    Some(format!("({})", parts.join(" OR ")))
}

/// Filter dialog dropdown option with occurrence count.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FilterOption {
    pub value: String,
    /// ts-rs 默认把 i64 映射为 bigint，前端统一用 number（JSON 序列化本就是 number）
    #[ts(type = "number")]
    pub count: i64,
}

/// Distinct values for the filter dialog dropdowns (top N by count each).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FilterOptions {
    pub channels: Vec<FilterOption>,
    pub providers: Vec<FilterOption>,
    pub task_categories: Vec<FilterOption>,
    pub keywords: Vec<FilterOption>,
    pub users: Vec<FilterOption>,
    pub computers: Vec<FilterOption>,
}

/// 每列下拉选项上限（值空间过大的列由前端输入过滤兜底）。
const FILTER_OPTIONS_LIMIT: i64 = 500;

/// 单列 DISTINCT + 计数。`column` 只来自硬编码调用点（无注入面）。
fn query_filter_column(
    conn: &rusqlite::Connection,
    column: &str,
) -> Result<Vec<FilterOption>, String> {
    let sql = format!(
        "SELECT {col}, COUNT(*) AS c FROM events \
         WHERE {col} IS NOT NULL AND {col} != '' \
         GROUP BY {col} ORDER BY c DESC, {col} ASC LIMIT {limit}",
        col = column,
        limit = FILTER_OPTIONS_LIMIT
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("下拉选项查询失败: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(FilterOption {
                value: row.get::<_, String>(0)?,
                count: row.get(1)?,
            })
        })
        .map_err(|e| format!("下拉选项查询失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

/// 筛选对话框各下拉的取值集合（每个会话首次打开时取一次并缓存于前端）。
pub fn query_filter_options(db_path: &str) -> Result<FilterOptions, String> {
    let conn =
        rusqlite::Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;
    Ok(FilterOptions {
        channels: query_filter_column(&conn, "channel")?,
        providers: query_filter_column(&conn, "provider_name")?,
        task_categories: query_filter_column(&conn, "task_category")?,
        keywords: query_filter_column(&conn, "keywords_name")?,
        users: query_filter_column(&conn, "user_name")?,
        computers: query_filter_column(&conn, "computer")?,
    })
}

// ---------------------------------------------------------------------------
// 规则热重算（统计页「更改规则」）
// ---------------------------------------------------------------------------

/// 场景表重建报告。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioRebuildReport {
    pub rules_used: Vec<String>,
    pub tables: Vec<ScenarioTableInfo>,
    /// 至少命中一条规则的事件数
    #[ts(type = "number")]
    pub matched_events: i64,
    /// 扫描的事件总数
    #[ts(type = "number")]
    pub scanned_events: i64,
}

/// 列出现有场景表（events / stat_% / sqlite_% 之外的全体表）。
fn list_scenario_table_names(conn: &rusqlite::Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' \
             AND name != 'events' AND name NOT LIKE 'stat\\_%' ESCAPE '\\' \
             AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
        )
        .map_err(|e| format!("列出场景表失败: {}", e))?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("列出场景表失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    Ok(names)
}

/// events 行 → ParsedEvent（列序与 [`reapply_rules`] 的 SELECT 一致，共 25 列）。
#[allow(clippy::too_many_lines)]
fn parsed_event_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ParsedEvent> {
    let get_u32 = |idx: usize| -> rusqlite::Result<Option<u32>> {
        Ok(row.get::<_, Option<i64>>(idx)?.and_then(|v| u32::try_from(v).ok()))
    };
    Ok(ParsedEvent {
        event_record_id: row.get::<_, Option<i64>>(0)?.and_then(|v| u64::try_from(v).ok()),
        event_time: row.get(1)?,
        provider_name: row.get(2)?,
        provider_guid: row.get(3)?,
        event_id: get_u32(4)?,
        // qualifiers / version 是解析期字段，分析库不落盘
        qualifiers: None,
        version: None,
        level: row.get::<_, Option<i64>>(5)?.and_then(|v| u8::try_from(v).ok()),
        severity: row.get(6)?,
        task_category: row.get(7)?,
        opcode: row.get(8)?,
        keywords: row.get(9)?,
        channel: row.get(10)?,
        computer: row.get(11)?,
        process_id: get_u32(12)?,
        thread_id: get_u32(13)?,
        user_name: row.get(14)?,
        user_sid: row.get(15)?,
        activity_id: row.get(16)?,
        related_activity_id: row.get(17)?,
        message: row.get(18)?,
        level_name: row.get(19)?,
        keywords_name: row.get(20)?,
        event_data: row.get(21)?,
        raw_xml: row.get(22)?,
        file_name: row.get(23)?,
        logon_type: row.get(24)?,
        sequence_number: row.get::<_, Option<i64>>(25)?.and_then(|v| u64::try_from(v).ok()),
        // render_via 是渲染期溯源字段，分析库不落盘；库内 message 均为管线期产物
        render_via: None,
    })
}

/// 在现有分析库上重跑规则路由（统计页「更改规则」热重算）：
/// 读 events 表 → SceneRouter 匹配 → DROP 全部旧场景表 → 按新规则重建。
/// events / stat_* 表与消息库产物不动；规则至少一条（场景表是可再生的派生数据）。
pub fn reapply_rules(db_path: &str, rules_paths: &[String]) -> Result<ScenarioRebuildReport, String> {
    if rules_paths.is_empty() {
        return Err("至少选择一个规则文件".to_string());
    }
    let rules = load_rules(rules_paths)?;
    let router = SceneRouter::new(rules);

    let mut conn =
        rusqlite::Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启事务失败: {}", e))?;

    // 1. 旧场景表全体 DROP（派生数据，可由规则重算再生）
    let old_tables = list_scenario_table_names(&tx)?;
    for t in &old_tables {
        let quoted = format!("\"{}\"", t.replace('"', "\"\""));
        tx.execute_batch(&format!("DROP TABLE IF EXISTS {}", quoted))
            .map_err(|e| format!("删除旧场景表 {} 失败: {}", t, e))?;
    }

    // 2. 单事务扫描 events → 路由 → 建表/插入
    const EVENT_COLS: &str =
        "event_record_id, event_time, provider_name, provider_guid, event_id, level, \
         severity, task_category, opcode, keywords, channel, computer, process_id, \
         thread_id, user_name, user_sid, activity_id, related_activity_id, message, \
         level_name, keywords_name, event_data, raw_xml, file_name, logon_type, sequence_number";
    let mut stmt = tx
        .prepare(&format!("SELECT {} FROM events", EVENT_COLS))
        .map_err(|e| format!("读取事件失败: {}", e))?;

    let mut tables_created: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut table_counts: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut scanned: i64 = 0;
    let mut matched: i64 = 0;

    let rows = stmt
        .query_map([], parsed_event_from_row)
        .map_err(|e| format!("读取事件失败: {}", e))?;
    for event in rows {
        let event = event.map_err(|e| format!("读取事件行失败: {}", e))?;
        scanned += 1;
        let mut hit = false;
        for rule in router.route(&event) {
            hit = true;
            if tables_created.insert(rule.table.clone()) {
                ensure_scenario_table(&tx, rule)?;
            }
            insert_scenario_event(&tx, rule, &event)?;
            *table_counts.entry(rule.table.clone()).or_insert(0) += 1;
        }
        if hit {
            matched += 1;
        }
    }
    drop(stmt);
    tx.commit().map_err(|e| format!("提交重建失败: {}", e))?;

    let mut tables: Vec<ScenarioTableInfo> = table_counts
        .into_iter()
        .map(|(name, row_count)| ScenarioTableInfo { name, row_count })
        .collect();
    tables.sort_by(|a, b| a.name.cmp(&b.name));

    Ok(ScenarioRebuildReport {
        rules_used: rules_paths.to_vec(),
        tables,
        matched_events: matched,
        scanned_events: scanned,
    })
}

/// 确保分析库具备白名单 EventData 生成列及其索引（幂等迁移）。
///
/// 新管线建表 DDL 已由 [`EVENT_DATA_INDEXED_FIELDS`] 驱动自带生成列；
/// 存量库（旧分析产物）缺列时 ALTER 补列 + 建索引。CREATE INDEX 一次性
/// 求值全表 JSON——big-evtx 203 万行预估 1~4 分钟（一次性，此后查询走
/// 索引毫秒级）。列在而索引缺（如中途取消）只补索引。
fn ensure_event_data_columns(conn: &rusqlite::Connection) -> Result<(), String> {
    let existing: std::collections::HashSet<String> = {
        let mut stmt = conn
            .prepare("PRAGMA table_info(events)")
            .map_err(|e| format!("读取 events 表结构失败: {}", e))?;
        let cols = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| format!("读取 events 表结构失败: {}", e))?
            .filter_map(|r| r.ok())
            .collect();
        cols
    };
    // R47：索引存在性检查与补建统一移交上游 ensure_events_indexes（幂等，逐索引计时日志）

    // 分页排序基础索引（ORDER BY event_record_id 无索引 = 8GB 库每页 15~23s 全表扫排序）。
    // R47：全部索引（核心+扩展）统一委托上游 ensure_events_indexes 幂等补建
    // （含逐索引 [info] 计时日志）——解析期 finalize_deferred 只建核心组，
    // 这里在首查路径一次性补齐扩展组；旧名 idx_events_record 兼容判断保留。
    for (key, col) in EVENT_DATA_INDEXED_FIELDS {
        if !existing.contains(*col) {
            // ADD COLUMN 无 IF NOT EXISTS：并发查询同时触发迁移时，另一连接
            // 可能已加列——duplicate column name 视为迁移成功（竞态容忍）。
            if let Err(e) = conn.execute_batch(&format!(
                "ALTER TABLE events ADD COLUMN {col} TEXT GENERATED ALWAYS AS (CAST(json_extract(event_data,'$.{key}') AS TEXT)) VIRTUAL"
            )) {
                if !e.to_string().contains("duplicate column name") {
                    return Err(format!("添加生成列 {col} 失败: {}", e));
                }
            }
        }
    }
    evtx_tools_core::storage::sqlite::ensure_events_indexes(conn)?;
    Ok(())
}

/// Build the WHERE clause and parameter list from [`EventsFilters`].
///
/// Returns `(where_sql, params)` where `where_sql` is either empty (no filters)
/// or starts with ` WHERE `.  `params` is a `Vec<Box<dyn rusqlite::types::ToSql>>`
/// for use with `rusqlite::Statement::query_map`.
/// 事件 ID 语法串非法时返回 Err（对话框负责前端校验，此处为最终防线）。
fn build_where_clause(
    filters: &Option<EventsFilters>,
) -> Result<(String, Vec<Box<dyn rusqlite::types::ToSql>>), String> {
    let filters = match filters {
        Some(f) => f,
        None => return Ok((String::new(), Vec::new())),
    };

    let mut clauses: Vec<String> = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    // Level filter: level IN (? , ?, ...)
    if let Some(ref levels) = filters.levels {
        if !levels.is_empty() {
            let placeholders: Vec<String> = levels.iter().map(|_| "?".to_string()).collect();
            clauses.push(format!("level IN ({})", placeholders.join(", ")));
            for lvl in levels {
                params.push(Box::new(*lvl));
            }
        }
    }

    // Time range: event_time >= ? AND event_time <= ?
    if let Some(ref start) = filters.time_start {
        if !start.is_empty() {
            clauses.push("event_time >= ?".to_string());
            params.push(Box::new(start.clone()));
        }
    }
    if let Some(ref end) = filters.time_end {
        if !end.is_empty() {
            clauses.push("event_time <= ?".to_string());
            params.push(Box::new(end.clone()));
        }
    }

    // Search text: searches across provider_name, event_id, level_name, task_category, message
    if let Some(ref text) = filters.search_text {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            let mode = filters
                .search_mode
                .as_deref()
                .unwrap_or("OR");
            let connector = if mode == "AND" { "AND" } else { "OR" };

            // Split by whitespace for multi-term search
            let terms: Vec<&str> = trimmed.split_whitespace().collect();
            if !terms.is_empty() {
                let term_clauses: Vec<String> = terms
                    .iter()
                    .map(|_| {
                        "(provider_name LIKE ? OR CAST(event_id AS TEXT) LIKE ? \
                         OR level_name LIKE ? OR task_category LIKE ? \
                         OR message LIKE ?)"
                            .to_string()
                    })
                    .collect();
                let combined = term_clauses.join(&format!(" {} ", connector));
                clauses.push(format!("({})", combined));
                for term in &terms {
                    let pattern = format!("%{}%", term);
                    for _ in 0..5 {
                        params.push(Box::new(pattern.clone()));
                    }
                }
            }
        }
    }

    // Event IDs: Win 风格 include/exclude 语法（"1,3,5-99,-76"）
    if let Some(ref spec_str) = filters.event_ids {
        let s = spec_str.trim();
        if !s.is_empty() {
            let spec = parse_event_id_spec(s)?;
            if let Some(group) =
                event_id_group_sql(&spec.include_ids, &spec.include_ranges, &mut params)
            {
                clauses.push(group);
            }
            if let Some(group) =
                event_id_group_sql(&spec.exclude_ids, &spec.exclude_ranges, &mut params)
            {
                clauses.push(format!("NOT {}", group));
            }
        }
    }

    // 结构化等值筛选（筛选对话框）：非空即过滤，全部占位符化
    for (value, column) in [
        (&filters.channel, "channel"),
        (&filters.provider, "provider_name"),
        (&filters.task_category, "task_category"),
        (&filters.keywords, "keywords_name"),
        (&filters.user_name, "user_name"),
        (&filters.computer, "computer"),
    ] {
        if let Some(v) = value {
            let v = v.trim();
            if !v.is_empty() {
                clauses.push(format!("{} = ?", column));
                params.push(Box::new(v.to_string()));
            }
        }
    }

    // EventData 字段级筛选（EAV 通解）：白名单生成列 IN（索引化）；
    // 白名单外字段回退查询时 json_extract（正确但大库慢）。
    if let Some(ref field_filters) = filters.event_data_fields {
        for ff in field_filters {
            let values: Vec<&String> =
                ff.values.iter().filter(|v| !v.trim().is_empty()).collect();
            if ff.field.trim().is_empty() || values.is_empty() {
                continue;
            }
            let field = ff.field.trim();
            let placeholders = values.iter().map(|_| "?".to_string()).collect::<Vec<_>>();
            let predicate = match EVENT_DATA_INDEXED_FIELDS
                .iter()
                .find(|(k, _)| *k == field)
            {
                Some((_, col)) => format!("{col} IN ({})", placeholders.join(", ")),
                None => format!(
                    "CAST(json_extract(event_data,'$.{field}') AS TEXT) IN ({})",
                    placeholders.join(", ")
                ),
            };
            clauses.push(predicate);
            for v in values {
                params.push(Box::new(v.clone()));
            }
        }
    }

    if clauses.is_empty() {
        Ok((String::new(), Vec::new()))
    } else {
        Ok((format!(" WHERE {}", clauses.join(" AND ")), params))
    }
}

/// Query paginated events with optional filters and sorting.
///
/// Returns structured `EventSummary` objects (not the raw string-based
/// `QueryResult`) suitable for the new event viewer layout.
/// 分析库只读连接缓存（分页查询池化：省 8GB 库冷启动开销 + mmap/页缓存跨查询复用）。
/// 连接 open 后即设读优化 PRAGMA；库文件只读使用，重解析覆盖文件时 mtime 变化——
/// 缓存连接对旧 inode 的读取仍一致（SQLite 覆盖写场景少见；analysis 库由快照语义
/// 一次性写出），若发现陈旧可后续挂 mtime 失效。
fn cached_read_connection(
    db_path: &str,
) -> Result<std::sync::MutexGuard<'static, std::collections::HashMap<String, rusqlite::Connection>>, String>
{
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, rusqlite::Connection>>,
    > = std::sync::OnceLock::new();
    let mut map = CACHE
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
        .lock()
        .map_err(|e| format!("连接缓存锁失败: {}", e))?;
    if !map.contains_key(db_path) {
        let conn = rusqlite::Connection::open(db_path)
            .map_err(|e| format!("打开数据库失败: {}", e))?;
        conn.execute_batch(
            "PRAGMA mmap_size = 268435456; PRAGMA cache_size = -64000; PRAGMA temp_store = MEMORY;",
        )
        .map_err(|e| format!("设置读优化 PRAGMA 失败: {}", e))?;
        map.insert(db_path.to_string(), conn);
    }
    Ok(map)
}

pub fn query_events(query: EventsQuery) -> Result<EventsResult, String> {
    let limit = query.limit.clamp(1, 500);
    let conn_guard = cached_read_connection(&query.db_path)?;
    let conn = conn_guard.get(&query.db_path).expect("缓存连接必存在");

    // EventData 字段筛选依赖白名单生成列——存量库缺列时幂等迁移（ALTER+索引）
    if query
        .filters
        .as_ref()
        .is_some_and(|f| f.event_data_fields.as_ref().is_some_and(|v| !v.is_empty()))
    {
        ensure_event_data_columns(conn)?;
    }

    let (where_clause, params) = build_where_clause(&query.filters)?;

    // Build ORDER BY
    let order_clause = match (&query.sort_field, &query.sort_order) {
        (Some(field), _) => {
            validate_sort_column(field)?;
            let dir = match query.sort_order.as_deref() {
                Some("asc") => "ASC",
                _ => "DESC",
            };
            // Use a quoted identifier — safe because we validated against an allow‑list
            format!(" ORDER BY \"{}\" {}", field, dir)
        }
        (None, _) => " ORDER BY event_record_id DESC".to_string(),
    };

    // Count total matching events（带会话级缓存：分析库只读，同筛选组合的
    // total 恒定——8GB 库上 count 需数完 ~百万候选（~2s），每页重复执行
    // 是分页卡顿主因之一。键 = db_path + WHERE 串；缓存连接换库自然隔离。
    let count_sql = format!("SELECT COUNT(*) FROM events{}", where_clause);
    let total: usize = {
        static COUNT_CACHE: std::sync::OnceLock<
            std::sync::Mutex<std::collections::HashMap<(String, String), usize>>,
        > = std::sync::OnceLock::new();
        let mut cache = COUNT_CACHE
            .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
            .lock()
            .map_err(|e| format!("count 缓存锁失败: {}", e))?;
        let cache_key = (
            query.db_path.clone(),
            format!("{}|{:?}", where_clause, query.filters),
        );
        *cache.entry(cache_key).or_insert_with(|| {
            let mut stmt = match conn.prepare(&count_sql) {
                Ok(s) => s,
                Err(e) => return 0, // 查询错误在 page 阶段如实暴露；此处占位
            };
            let params_refs: Vec<&dyn rusqlite::types::ToSql> =
                params.iter().map(|p| p.as_ref()).collect();
            stmt.query_row(params_refs.as_slice(), |row| row.get::<_, i64>(0))
                .unwrap_or(0) as usize
        })
    };

    // Query events for the current page
    let data_sql = format!(
        "SELECT event_record_id, event_time, provider_name, event_id, \
                level, level_name, task_category, message, \
                channel, computer, user_name \
         FROM events{}{} LIMIT ? OFFSET ?",
        where_clause, order_clause
    );

    let mut stmt = conn
        .prepare(&data_sql)
        .map_err(|e| format!("查询准备失败: {}", e))?;

    // Build parameter list with limit/offset appended
    let mut all_params: Vec<Box<dyn rusqlite::types::ToSql>> = params;
    all_params.push(Box::new(limit as i64));
    all_params.push(Box::new(query.offset as i64));
    let params_refs: Vec<&dyn rusqlite::types::ToSql> =
        all_params.iter().map(|p| p.as_ref()).collect();

    let events: Vec<EventSummary> = stmt
        .query_map(params_refs.as_slice(), |row| {
            Ok(EventSummary {
                event_record_id: row.get(0)?,
                timestamp: row.get(1).ok(),
                provider_name: row.get(2).ok(),
                event_id: row.get(3).ok(),
                level: row.get(4).ok(),
                level_name: row.get(5).ok(),
                task_category: row.get(6).ok(),
                message: row.get(7).ok(),
                channel: row.get(8).ok(),
                computer: row.get(9).ok(),
                user_name: row.get(10).ok(),
            })
        })
        .map_err(|e| format!("查询执行失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(EventsResult { events, total })
}

/// Fetch the full detail for a single event by its `event_record_id`.
///
/// Used when a user selects a row in the event table to populate the
/// bottom detail panel.
pub fn get_event_detail(db_path: String, event_record_id: i64) -> Result<EventDetail, String> {
    let conn =
        rusqlite::Connection::open(&db_path).map_err(|e| format!("打开数据库失败: {}", e))?;

    conn.query_row(
        "SELECT event_record_id, event_time, provider_name, provider_guid, \
                event_id, level, level_name, severity, task_category, \
                opcode, keywords, keywords_name, channel, computer, \
                process_id, thread_id, user_name, user_sid, \
                activity_id, related_activity_id, message, event_data, raw_xml \
         FROM events WHERE event_record_id = ?",
        [event_record_id],
        |row| {
            Ok(EventDetail {
                event_record_id: row.get(0)?,
                timestamp: row.get(1).ok(),
                provider_name: row.get(2).ok(),
                provider_guid: row.get(3).ok(),
                event_id: row.get(4).ok(),
                level: row.get(5).ok(),
                level_name: row.get(6).ok(),
                severity: row.get(7).ok(),
                task_category: row.get(8).ok(),
                opcode: row.get(9).ok(),
                keywords: row.get(10).ok(),
                keywords_name: row.get(11).ok(),
                channel: row.get(12).ok(),
                computer: row.get(13).ok(),
                process_id: row.get(14).ok(),
                thread_id: row.get(15).ok(),
                user_name: row.get(16).ok(),
                user_sid: row.get(17).ok(),
                activity_id: row.get(18).ok(),
                related_activity_id: row.get(19).ok(),
                message: row.get(20).ok(),
                event_data: row.get(21).ok(),
                raw_xml: row.get(22).ok(),
            })
        },
    )
    .map_err(|e| format!("查询事件详情失败: {}", e))
}

// ---------------------------------------------------------------------------
// Statistics & scenario tables（pipeline 落库的 stat_* / rule 路由表,Phase-4 UI）
// ---------------------------------------------------------------------------

/// 一条「名称 → 计数」统计行(级别/通道/来源/机器共用)。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StatEntry {
    pub name: String,
    #[ts(type = "number")]
    pub count: i64,
}

/// Top EventID 统计行。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventIdStat {
    #[ts(type = "number")]
    pub event_id: i64,
    pub provider_name: Option<String>,
    #[ts(type = "number")]
    pub count: i64,
}

/// 每小时事件量。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct HourlyStat {
    pub hour_bucket: String,
    #[ts(type = "number")]
    pub count: i64,
}

/// 统计视图数据——来自 pipeline 写入的 7 张 stat_* 表。
/// 旧版分析库(迁移前管线产物)没有这些表时 `has_stats = false`。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EventStats {
    pub has_stats: bool,
    pub severity: Vec<StatEntry>,
    pub channel: Vec<StatEntry>,
    pub source: Vec<StatEntry>,
    pub computer: Vec<StatEntry>,
    pub event_id: Vec<EventIdStat>,
    pub hourly: Vec<HourlyStat>,
}

/// 场景表清单(解析期由规则路由命中的 rule.table)。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioTableInfo {
    pub name: String,
    /// ts-rs 默认把 i64 映射为 bigint，前端统一用 number
    #[ts(type = "number")]
    pub row_count: i64,
}

/// 场景表数据(动态列,值统一字符串化,前端按列名渲染)。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ScenarioData {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

fn table_exists(conn: &rusqlite::Connection, name: &str) -> Result<bool, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get(0),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(|e| format!("查询表清单失败: {}", e))?;
    Ok(found.is_some())
}

/// 标识符白名单:场景表名经 SQL 拼接(标识符无法参数化),只放行
/// `[A-Za-z_][A-Za-z0-9_]*`——表名取自我们自己的 sqlite_master 清单,
/// 校验是防异常库文件的纵深防御。
fn is_safe_identifier(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Query aggregated stats from the `stat_*` tables written by the pipeline.
pub fn query_event_stats(db_path: &str) -> Result<EventStats, String> {
    let conn =
        rusqlite::Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;

    if !table_exists(&conn, "stat_severity")? {
        return Ok(EventStats {
            has_stats: false,
            severity: vec![],
            channel: vec![],
            source: vec![],
            computer: vec![],
            event_id: vec![],
            hourly: vec![],
        });
    }

    let query_name_counts = |table: &str, name_col: &str| -> Result<Vec<StatEntry>, String> {
        let sql = format!(
            "SELECT {name_col}, count FROM {table} ORDER BY count DESC LIMIT 20"
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("查询 {table} 失败: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(StatEntry {
                    name: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    count: row.get(1)?,
                })
            })
            .map_err(|e| format!("查询 {table} 失败: {}", e))?
            .filter_map(|r| r.ok())
            .collect();
        Ok(rows)
    };

    let severity = query_name_counts("stat_severity", "severity")?;
    let channel = query_name_counts("stat_channel", "channel")?;
    let source = query_name_counts("stat_source", "provider_name")?;
    let computer = query_name_counts("stat_computer", "computer")?;

    let mut event_id_stmt = conn
        .prepare("SELECT event_id, provider_name, count FROM stat_event_id ORDER BY count DESC LIMIT 20")
        .map_err(|e| format!("查询 stat_event_id 失败: {}", e))?;
    let event_id = event_id_stmt
        .query_map([], |row| {
            Ok(EventIdStat {
                event_id: row.get(0)?,
                provider_name: row.get(1)?,
                count: row.get(2)?,
            })
        })
        .map_err(|e| format!("查询 stat_event_id 失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let mut hourly_stmt = conn
        .prepare("SELECT hour_bucket, count FROM stat_hourly ORDER BY hour_bucket ASC LIMIT 720")
        .map_err(|e| format!("查询 stat_hourly 失败: {}", e))?;
    let hourly = hourly_stmt
        .query_map([], |row| {
            Ok(HourlyStat {
                hour_bucket: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                count: row.get(1)?,
            })
        })
        .map_err(|e| format!("查询 stat_hourly 失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(EventStats {
        has_stats: true,
        severity,
        channel,
        source,
        computer,
        event_id,
        hourly,
    })
}

/// List scenario tables (rule-routed tables = everything except the events
/// table and the stat_* aggregates) with row counts.
pub fn query_scenario_tables(db_path: &str) -> Result<Vec<ScenarioTableInfo>, String> {
    let conn =
        rusqlite::Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;
    let mut stmt = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' \
             AND name != 'events' AND name NOT LIKE 'stat\\_%' ESCAPE '\\' \
             AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
        )
        .map_err(|e| format!("查询表清单失败: {}", e))?;
    let names: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| format!("查询表清单失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let mut out = Vec::new();
    for name in names {
        if !is_safe_identifier(&name) {
            continue;
        }
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM \"{}\"", name), [], |r| r.get(0))
            .unwrap_or(0);
        out.push(ScenarioTableInfo {
            name,
            row_count: count,
        });
    }
    Ok(out)
}

/// Fetch rows of one scenario table (dynamic columns, values stringified).
pub fn query_scenario_data(
    db_path: &str,
    table: &str,
    limit: usize,
) -> Result<ScenarioData, String> {
    if !is_safe_identifier(table) {
        return Err(format!("非法表名: {}", table));
    }
    let conn =
        rusqlite::Connection::open(db_path).map_err(|e| format!("打开数据库失败: {}", e))?;
    if !table_exists(&conn, table)? {
        return Err(format!("场景表不存在: {}", table));
    }

    let limit = limit.clamp(1, 200);
    let mut col_stmt = conn
        .prepare(&format!("PRAGMA table_info(\"{}\")", table))
        .map_err(|e| format!("读取表结构失败: {}", e))?;
    let columns: Vec<String> = col_stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("读取表结构失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    let sql = format!("SELECT * FROM \"{}\" LIMIT {}", table, limit);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("查询场景表失败: {}", e))?;
    let col_count = columns.len();
    let rows = stmt
        .query_map([], |row| {
            let mut vals = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let v: rusqlite::types::Value = row.get(i)?;
                vals.push(match v {
                    rusqlite::types::Value::Null => String::new(),
                    rusqlite::types::Value::Integer(n) => n.to_string(),
                    rusqlite::types::Value::Real(f) => f.to_string(),
                    rusqlite::types::Value::Text(s) => s,
                    rusqlite::types::Value::Blob(b) => format!("<BLOB {}B>", b.len()),
                });
            }
            Ok(vals)
        })
        .map_err(|e| format!("查询场景表失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(ScenarioData { columns, rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_scan_evtx_channels_invalid_path() {
        let result = scan_evtx_channels("Z:\\nonexistent_xyzzy_path.evtx".to_string(), None);
        assert!(result.is_err(), "should error on nonexistent file");
    }

    #[test]
    fn test_scan_evtx_channels_with_real_file() {
        let manifest_dir = env!("CARGO_MANIFEST_DIR");
        let path = format!(
            "{}/../../../crates/hotech-evtx/data/test-dataset/evtx/\
             CA_4624_4625_LogonType2_LogonProc_chrome.evtx",
            manifest_dir
        );
        let real_path = std::path::Path::new(&path);
        if !real_path.exists() {
            eprintln!("SKIP: test EVTX file not found at {}", path);
            return;
        }

        let result = scan_evtx_channels(path, None);
        assert!(result.is_ok(), "should succeed on real file: {:?}", result);
        let channels = result.unwrap();
        assert!(!channels.is_empty(), "should have at least one channel");
        assert!(
            channels.contains(&"Security".to_string()),
            "should contain 'Security' channel, got: {:?}",
            channels
        );
    }

    // ── list_rules tests ──

    #[test]
    fn test_list_rules_nonexistent_dir() {
        let result = list_rules("Z:\\nonexistent_rules_dir_xyzzy".to_string());
        assert!(result.is_err(), "should error on nonexistent directory");
    }

    #[test]
    fn test_list_rules_empty_dir() {
        let dir = std::env::temp_dir().join(format!(
            "evtx_rules_test_empty_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let result = list_rules(dir.to_string_lossy().to_string());
        assert!(result.is_ok(), "empty dir should succeed: {:?}", result);
        assert!(result.unwrap().is_empty(), "should return empty vec");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_rules_with_valid_yaml() {
        let dir = std::env::temp_dir().join(format!(
            "evtx_rules_test_valid_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let yaml_content = r#"
name: Test Rule
table: TestTable
channels:
  - Security
  - System
event_ids:
  - 4624
  - 4625
"#;
        let yaml_path = dir.join("test_rule.yaml");
        std::fs::write(&yaml_path, yaml_content).unwrap();

        let result = list_rules(dir.to_string_lossy().to_string());
        assert!(result.is_ok(), "should succeed: {:?}", result);
        let rules = result.unwrap();
        assert_eq!(rules.len(), 1, "should have 1 rule");
        assert_eq!(rules[0].name, "Test Rule");
        assert_eq!(rules[0].table, "TestTable");
        assert_eq!(rules[0].channels, vec!["Security", "System"]);
        assert_eq!(rules[0].event_ids, vec![4624, 4625]);
        assert!(rules[0].file_path.ends_with("test_rule.yaml"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_rules_skips_non_yaml_files() {
        let dir = std::env::temp_dir().join(format!(
            "evtx_rules_test_skip_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        // Valid YAML
        std::fs::write(
            dir.join("valid.yaml"),
            "name: A\ntable: B\nchannels:\n  - Security\nevent_ids:\n  - 4624\n",
        )
        .unwrap();
        // Non-YAML file
        std::fs::write(dir.join("notes.txt"), "not a yaml").unwrap();
        // No extension
        std::fs::write(dir.join("no_ext"), "name: C\ntable: D\n").unwrap();

        let result = list_rules(dir.to_string_lossy().to_string());
        assert!(result.is_ok());
        assert_eq!(result.unwrap().len(), 1, "only the .yaml file should be parsed");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_rules_skips_malformed_yaml() {
        let dir = std::env::temp_dir().join(format!(
            "evtx_rules_test_bad_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        // Valid YAML
        std::fs::write(
            dir.join("good.yaml"),
            "name: Good Rule\ntable: GoodTable\nchannels:\n  - Security\nevent_ids:\n  - 4624\n",
        )
        .unwrap();
        // Bad YAML (not a map)
        std::fs::write(dir.join("bad.yaml"), "12345").unwrap();

        let result = list_rules(dir.to_string_lossy().to_string());
        assert!(result.is_ok());
        let rules = result.unwrap();
        assert_eq!(rules.len(), 1, "only the valid yaml should be parsed");
        assert_eq!(rules[0].name, "Good Rule");

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── parse_evtx_to_db tests ──

    fn evtx_to_db_stem(evtx_path: &str) -> String {
        std::path::Path::new(evtx_path)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "events".to_string())
    }

    #[test]
    fn test_parse_evtx_to_db_creates_events_db() {
        let manifest_dir = env!("CARGO_MANIFEST_DIR");
        let evtx_path = format!(
            "{}/../../../crates/hotech-evtx/data/test-dataset/evtx/\
             CA_4624_4625_LogonType2_LogonProc_chrome.evtx",
            manifest_dir
        );
        let real_path = std::path::Path::new(&evtx_path);
        if !real_path.exists() {
            eprintln!("SKIP: test EVTX file not found at {}", evtx_path);
            return;
        }

        let db_stem = evtx_to_db_stem(&evtx_path);
        let db_filename = format!("{}.db", db_stem);

        let output_dir = std::env::temp_dir().join(format!(
            "evtx_parse_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let progress_events: std::sync::Arc<
            std::sync::Mutex<Vec<(String, usize, usize)>>,
        > = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let cb: Arc<dyn Fn(&str, usize, usize) + Send + Sync> = {
            let events = Arc::clone(&progress_events);
            Arc::new(move |phase: &str, current: usize, total: usize| {
                events
                    .lock()
                    .unwrap()
                    .push((phase.to_string(), current, total));
            })
        };
        let result = parse_evtx_to_db(
            &evtx_path,
            &output_dir.to_string_lossy(),
            &[],
            None::<&str>,
            false,
            cb,
        );
        assert!(result.is_ok(), "parse_evtx_to_db should succeed: {:?}", result);

        // Verify DB exists with EVTX-derived name
        let db_path = output_dir.join(&db_filename);
        assert!(db_path.exists(), "{} should exist", db_filename);

        // Open and verify events were inserted
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert!(count > 0, "should have at least one event, got {}", count);

        // Verify report.json was written with enhanced structure
        let report_path = output_dir.join("report.json");
        assert!(report_path.exists(), "report.json should exist");
        let report_content = std::fs::read_to_string(&report_path).unwrap();
        let report: serde_json::Value = serde_json::from_str(&report_content).unwrap();

        // Top-level fields
        assert_eq!(report["config_name"], "evtx-analysis");
        assert!(report["total_seconds"].as_f64().unwrap() > 0.0, "duration should be > 0");

        // Time should have timezone offset (e.g. +08:00)
        let time_str = report["time"].as_str().unwrap();
        assert!(
            time_str.contains('+') || time_str.contains('-'),
            "time should have timezone offset, got: {}",
            time_str
        );

        // Summary
        assert_eq!(report["summary"]["total"], 1);
        assert_eq!(report["summary"]["passed"], 1);

        // Sources
        let sources = report["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 1);
        let src = &sources[0];
        assert_eq!(src["path"], db_filename);
        assert_eq!(src["module"], "evtx-analysis");
        assert!(src["label"].as_str().unwrap().contains(".evtx"));
        assert_eq!(src["render"], "evtx-view");
        assert!(src["duration"].as_f64().unwrap() > 0.0, "source duration should be > 0");

        // Source summary should contain channel name and event count
        let summary = src["summary"].as_str().unwrap();
        assert!(summary.contains('·'), "summary should contain '·' separator: {}", summary);
        assert!(summary.contains("events"), "summary should mention events: {}", summary);

        // Variables
        let vars = &report["variables"];
        assert!(vars["db_path"].as_str().unwrap().ends_with(&db_filename));
        assert_eq!(vars["evtx_path"], evtx_path);
        assert!(vars["rules_used"].is_array());

        // Verify progress events(收尾必须是 done 终态,current=total=真实写入数)
        let progress_events = progress_events.lock().unwrap().clone();
        assert!(!progress_events.is_empty(), "should have progress events");
        let (last_phase, last_current, last_total) = progress_events.last().unwrap();
        assert_eq!(last_phase, "done", "最后一条必须是 done 终态事件");
        assert_eq!(*last_current, *last_total, "done 事件 current==total");
        assert_eq!(*last_current as i64, count, "done 事件的写入数应等于入库条数");

        let _ = std::fs::remove_dir_all(&output_dir);
    }

    #[test]
    fn test_parse_evtx_to_db_invalid_path() {
        let output_dir = std::env::temp_dir().join(format!(
            "evtx_parse_err_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let result = parse_evtx_to_db(
            "Z:\\nonexistent_xyzzy_path.evtx",
            &output_dir.to_string_lossy(),
            &[],
            None::<&str>,
            false,
            Arc::new(|_: &str, _: usize, _: usize| {}),
        );
        assert!(result.is_err(), "should error on nonexistent file");
    }

    #[test]
    fn test_parse_evtx_to_db_channel_progress() {
        let manifest_dir = env!("CARGO_MANIFEST_DIR");
        let evtx_path = format!(
            "{}/../../../crates/hotech-evtx/data/test-dataset/evtx/\
             CA_4624_4625_LogonType2_LogonProc_chrome.evtx",
            manifest_dir
        );
        let real_path = std::path::Path::new(&evtx_path);
        if !real_path.exists() {
            eprintln!("SKIP: test EVTX file not found at {}", evtx_path);
            return;
        }

        let output_dir = std::env::temp_dir().join(format!(
            "evtx_channel_progress_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let output_dir_str = output_dir.to_string_lossy().to_string();
        let (tx, rx) = std::sync::mpsc::channel::<ParseProgress>();

        // Simulate the fix's pattern: spawn parsing on a background thread
        // and collect progress via channel (mimics spawn_blocking + emit).
        let parse_handle = std::thread::spawn(move || {
            let pcb: ParseProgressCallback = Arc::new(
                move |phase: &str, current: usize, total: usize| {
                    let percent = if phase == "parsing" && total > 0 {
                        current as f64 / total as f64 * 100.0
                    } else {
                        0.0
                    };
                    // In the real fix, this is `app.emit("parse-progress", &p)`
                    // called from inside `tauri::async_runtime::spawn_blocking`.
                    let _ = tx.send(ParseProgress {
                        phase: phase.to_string(),
                        current,
                        total,
                        percent,
                    });
                },
            );
            parse_evtx_to_db(
                &evtx_path,
                &output_dir_str,
                &[],
                None::<&str>,
                false,
                pcb,
            )
        });

        // Collect all progress events from the channel
        let events: Vec<ParseProgress> = rx.iter().collect();

        // Assert events were generated
        assert!(
            !events.is_empty(),
            "Zero progress events received from channel.\n\
             This indicates the sync-command event-queuing bug:\n\
             events emitted from the main thread never reach listeners\n\
             until the command returns."
        );

        // Verify event ordering
        assert_eq!(events[0].current, 0,
            "first progress event should report 0");
        assert_eq!(
            events.last().unwrap().current,
            events.last().unwrap().total,
            "final event current should equal total"
        );

        // Parse should have succeeded
        let result = parse_handle.join()
            .expect("parse thread panicked")
            .expect("parse failed");
        let _ = &result;

        let _ = std::fs::remove_dir_all(&output_dir);
    }

    // ── query_events tests ──

    fn create_test_db() -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "evtx_structured_query_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("test_events.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE events (
                event_record_id INTEGER NOT NULL,
                event_time TEXT,
                provider_name TEXT,
                provider_guid TEXT,
                event_id INTEGER,
                level INTEGER,
                severity TEXT,
                task_category TEXT,
                opcode TEXT,
                keywords TEXT,
                channel TEXT,
                computer TEXT,
                process_id INTEGER,
                thread_id INTEGER,
                user_name TEXT,
                user_sid TEXT,
                activity_id TEXT,
                related_activity_id TEXT,
                message TEXT,
                level_name TEXT,
                keywords_name TEXT,
                event_data TEXT,
                raw_xml TEXT,
                file_name TEXT,
                logon_type TEXT,
                sequence_number INTEGER
            );
            INSERT INTO events VALUES
                (1, '2026-07-10T08:00:00Z', 'Security-Auditing', NULL, 4625, 2, '错误', '登录', NULL, '审核失败', 'Security', 'PC-1', 4, 123, 'Administrator', NULL, NULL, NULL,
                 '登录失败：帐户名 Administrator。', '错误', NULL, '{\"TargetUserName\":\"admin\",\"LogonType\":\"2\"}', NULL, 'test.evtx', '2', NULL),
                (2, '2026-07-10T08:05:00Z', 'Kernel-Power', NULL, 41, 3, '警告', '开机/唤醒', NULL, NULL, 'System', 'PC-1', 4, 456, NULL, NULL, NULL, NULL,
                 '系统未正常关机。', '警告', NULL, NULL, NULL, 'test.evtx', NULL, NULL),
                (3, '2026-07-10T08:10:00Z', 'Security-Auditing', NULL, 4624, 0, '信息', '登录', NULL, '审核成功', 'Security', 'PC-1', 4, 789, 'SYSTEM', 'S-1-5-18', NULL, NULL,
                 '登录成功：用户 SYSTEM。', '信息', '审核成功', NULL, NULL, 'test.evtx', NULL, NULL),
                (4, '2026-07-10T09:00:00Z', 'SCM', NULL, 7036, 0, '信息', '服务状态', NULL, NULL, 'System', 'SRV-01', 888, 111, 'LOCAL SERVICE', NULL, NULL, NULL,
                 '服务进入指定状态。', '信息', NULL, NULL, NULL, 'test.evtx', NULL, NULL),
                (5, '2026-07-10T09:30:00Z', 'Application Error', NULL, 1000, 2, '错误', '应用错误', NULL, NULL, 'Application', 'PC-1', 1234, 222, 'User1', NULL, NULL, NULL,
                 '应用程序错误，已终止运行。', '错误', NULL, NULL, NULL, 'test.evtx', NULL, NULL)
            ;"
        ).unwrap();
        let _ = conn.close();
        (dir, db_path)
    }

    #[test]
    fn test_query_events_basic_no_filters() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: None,
        })
        .unwrap();
        assert_eq!(result.total, 5, "should have 5 events total");
        assert_eq!(result.events.len(), 5, "should return all 5 events");
        // Default sort: event_record_id DESC → id 5 first
        assert_eq!(result.events[0].event_record_id, 5);
        assert_eq!(result.events[4].event_record_id, 1);
    }

    #[test]
    fn test_query_events_with_pagination() {
        let (_dir, db_path) = create_test_db();
        // Page 1: 2 items
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 2,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: None,
        })
        .unwrap();
        assert_eq!(result.total, 5);
        assert_eq!(result.events.len(), 2);
        assert_eq!(result.events[0].event_record_id, 1);
        assert_eq!(result.events[1].event_record_id, 2);

        // Page 2: 2 items
        let result2 = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 2,
            limit: 2,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: None,
        })
        .unwrap();
        assert_eq!(result2.total, 5);
        assert_eq!(result2.events.len(), 2);
        assert_eq!(result2.events[0].event_record_id, 3);
        assert_eq!(result2.events[1].event_record_id, 4);
    }

    #[test]
    fn test_query_events_level_filter() {
        let (_dir, db_path) = create_test_db();
        // Filter by level 2 (Error)
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: Some(EventsFilters {
                search_text: None,
                search_mode: None,
                levels: Some(vec![2]),
                time_start: None,
                time_end: None,
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 2, "should have 2 error events");
        assert_eq!(result.events[0].event_id, Some(4625));
        assert_eq!(result.events[1].event_id, Some(1000));
    }

    // ── parse_event_id_spec ──

    #[test]
    fn test_parse_event_id_spec_mixed() {
        let spec = parse_event_id_spec("1,3,5-99,-76,-100-200").unwrap();
        assert_eq!(spec.include_ids, vec![1, 3]);
        assert_eq!(spec.include_ranges, vec![(5, 99)]);
        assert_eq!(spec.exclude_ids, vec![76]);
        assert_eq!(spec.exclude_ranges, vec![(100, 200)]);
    }

    #[test]
    fn test_parse_event_id_spec_empty_is_no_filter() {
        assert!(parse_event_id_spec("").unwrap().is_empty());
        assert!(parse_event_id_spec("   ").unwrap().is_empty());
    }

    #[test]
    fn test_parse_event_id_spec_only_excludes() {
        let spec = parse_event_id_spec("-76").unwrap();
        assert!(spec.include_ids.is_empty() && spec.include_ranges.is_empty());
        assert_eq!(spec.exclude_ids, vec![76]);
    }

    #[test]
    fn test_parse_event_id_spec_errors() {
        let err = parse_event_id_spec("8233-").unwrap_err();
        assert!(err.contains("范围两端必填"), "范围缺右端: {err}");
        assert!(parse_event_id_spec("-99-5").is_err(), "范围倒序");
        assert!(parse_event_id_spec("1,,2").is_err(), "空项");
        assert!(parse_event_id_spec("abc").is_err(), "非数字");
        assert!(parse_event_id_spec("99999999999").is_err(), "超 u32");
    }

    #[test]
    fn test_parse_event_id_spec_too_many_terms() {
        let s: String = (0..EVENT_ID_SPEC_MAX_TERMS + 1)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(parse_event_id_spec(&s).is_err());
    }

    // ── query_events 新筛选字段 ──

    #[test]
    fn test_query_events_event_ids_filter() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: Some(EventsFilters {
                event_ids: Some("41,1000,4624-4625,-7036".to_string()),
                ..Default::default()
            }),
        })
        .unwrap();
        // include 41,1000,4624..4625 → 4 条；-7036 排除项不在 include 集内
        let ids: Vec<i64> = result.events.iter().filter_map(|e| e.event_id).collect();
        assert_eq!(ids, vec![41, 1000, 4624, 4625]);
        assert_eq!(result.total, 4);
    }

    #[test]
    fn test_query_events_event_ids_exclude_only() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: Some(EventsFilters {
                event_ids: Some("-4625".to_string()),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 4, "排除 4625 后应剩 4 条");
        assert!(result.events.iter().all(|e| e.event_id != Some(4625)));
    }

    #[test]
    fn test_query_events_event_ids_invalid_errors() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                event_ids: Some("8233-".to_string()),
                ..Default::default()
            }),
        });
        let err = result.unwrap_err();
        assert!(err.contains("范围两端必填"), "实际错误: {err}");
    }

    #[test]
    fn test_query_events_structured_equal_filters() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                channel: Some("Security".to_string()),
                user_name: Some("Administrator".to_string()),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 1, "Security + Administrator 只命中事件 1");
        assert_eq!(result.events[0].event_id, Some(4625));
        // 信息列回传：channel/computer/user_name
        assert_eq!(result.events[0].channel.as_deref(), Some("Security"));
        assert_eq!(result.events[0].computer.as_deref(), Some("PC-1"));
        assert_eq!(result.events[0].user_name.as_deref(), Some("Administrator"));
    }

    #[test]
    fn test_query_events_combined_filters_are_and() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                levels: Some(vec![2]),
                provider: Some("Application Error".to_string()),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 1);
        assert_eq!(result.events[0].event_id, Some(1000));
    }

    // ── reapply_rules（规则热重算）──

    fn write_rule_yaml(dir: &std::path::Path, filename: &str, yaml: &str) -> String {
        let path = dir.join(filename);
        std::fs::write(&path, yaml).unwrap();
        path.to_string_lossy().to_string()
    }

    #[test]
    fn test_reapply_rules_empty_selection_errors() {
        let (_dir, db_path) = create_test_db();
        let err = reapply_rules(&db_path.to_string_lossy().to_string(), &[]).unwrap_err();
        assert!(err.contains("至少选择一个规则文件"));
    }

    #[test]
    fn test_reapply_rules_rebuilds_and_drops_old_tables() {
        let (tmp, db_path) = create_test_db();
        let rule_a = write_rule_yaml(
            &tmp,
            "a.yml",
            "name: 场景A\ntable: scen_a\ncolumns: [event_id, message]\nevent_ids: [4625]\n",
        );
        let rule_b = write_rule_yaml(
            &tmp,
            "b.yml",
            "name: 场景B\ntable: scen_b\ncolumns: [event_record_id, provider_name]\nchannels: [System]\n",
        );
        let db = db_path.to_string_lossy().to_string();

        // 两条规则：A 命中 4625×1；B 命中 System 通道 ×2（事件 2、4）
        let report = reapply_rules(&db, &[rule_a.clone(), rule_b.clone()]).unwrap();
        assert_eq!(report.scanned_events, 5);
        assert_eq!(report.matched_events, 3, "事件 1 + 事件 2/4");
        let names: Vec<&str> = report.tables.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["scen_a", "scen_b"]);
        let a = report.tables.iter().find(|t| t.name == "scen_a").unwrap();
        assert_eq!(a.row_count, 1);
        let b = report.tables.iter().find(|t| t.name == "scen_b").unwrap();
        assert_eq!(b.row_count, 2);

        // 只保留规则 A 重跑 → 旧 scen_b 必须被 DROP，scen_a 重建
        let report2 = reapply_rules(&db, &[rule_a]).unwrap();
        let names2: Vec<&str> = report2.tables.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names2, vec!["scen_a"]);
        assert_eq!(report2.tables[0].row_count, 1);

        // 直接验证库内表集合：无 scen_b、events/stat 表不受影响
        let conn = rusqlite::Connection::open(&db).unwrap();
        let tables: Vec<String> = list_scenario_table_names(&conn).unwrap();
        assert!(!tables.iter().any(|t| t == "scen_b"));
        assert!(tables.iter().any(|t| t == "scen_a"));
    }

    // ── event_data_fields（通解：新库真实列直查 / 存量库生成列迁移）──

    #[test]
    fn test_query_events_event_data_fields_real_column() {
        let (_dir, db_path) = create_test_db();
        // fixture 已含 logon_type 真实列（parser 源头抽取产物）：事件 1 (4625) = '2'
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                event_ids: Some("4624,4625".to_string()),
                event_data_fields: Some(vec![EventDataFieldFilter {
                    field: "LogonType".to_string(),
                    values: ["2", "4", "10", "11", "12"]
                        .iter()
                        .map(|s| s.to_string())
                        .collect(),
                }]),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 1);
        assert_eq!(result.events[0].event_id, Some(4625));

        // 回填后物化表已就位：LogonType=12 不得命中（值归一后无边界误中）
        let none = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                event_data_fields: Some(vec![EventDataFieldFilter {
                    field: "LogonType".to_string(),
                    values: vec!["12".to_string()],
                }]),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(none.total, 0);
    }

    #[test]
    fn test_query_events_event_data_fields_legacy_column_migration() {
        let (_dir, db_path) = create_test_db();
        // 存量库路径：移除真实列（模拟旧解析产物）→ ensure 幂等迁移回同名生成列
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch("DROP INDEX IF EXISTS idx_events_logon_type; ALTER TABLE events DROP COLUMN logon_type;")
                .unwrap();
        }
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                event_ids: Some("4624,4625".to_string()),
                event_data_fields: Some(vec![EventDataFieldFilter {
                    field: "LogonType".to_string(),
                    values: vec!["2".to_string()],
                }]),
                ..Default::default()
            }),
        })
        .unwrap();
        // 生成列从 event_data JSON 求值："LogonType":"2"（字符串形态）→ '2' 命中
        assert_eq!(result.total, 1);
        assert_eq!(result.events[0].event_id, Some(4625));
    }

    #[test]
    fn test_query_events_event_data_fields_and_with_channel() {
        let (_dir, db_path) = create_test_db();
        // 与其它条件 AND：channel 不匹配时即使字段命中也不返回
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: None,
            sort_order: None,
            filters: Some(EventsFilters {
                channel: Some("System".to_string()),
                event_data_fields: Some(vec![EventDataFieldFilter {
                    field: "LogonType".to_string(),
                    values: vec!["2".to_string()],
                }]),
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 0);
    }

    /// 调研探针（#[ignore]，本地跑 `cargo test --lib -- --ignored --nocapture`）：
    /// big-evtx（203 万行 Security 库）上实测三类方案——查询时 json_extract /
    /// json_each（均不可交互）/ EAV 物化（event_data_fields 回填 + 索引查询，通解）。
    /// 路径不存在时跳过（CI 无该数据集）。
    #[test]
    #[ignore]
    fn test_json1_probe_big_evtx() {
        let path = "E:/Code/evet/evtx-parity-test/big-evtx/Security.evtx-analysis/Security.db";
        // EAV 回填需要写入——真实场景 query_events 即以可写打开分析库
        let Ok(mut db) = rusqlite::Connection::open(path) else {
            eprintln!("[skip] big-evtx 数据集不存在: {path}");
            return;
        };
        let ver: String = db
            .query_row("SELECT sqlite_version()", [], |r| r.get(0))
            .unwrap();

        // 基线:仅 event_id 谓词
        let t0 = std::time::Instant::now();
        let base: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM events WHERE event_id IN (4624,4625)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let base_ms = t0.elapsed().as_millis();

        // 方案A:查询时 json_extract（全 JSON 解析，反模式对照）
        let t1 = std::time::Instant::now();
        let hit: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM events WHERE event_id IN (4624,4625)                  AND CAST(json_extract(event_data,'$.LogonType') AS TEXT)                  IN ('2','4','10','11','12')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let json_ms = t1.elapsed().as_millis();

        // 方案B（通解）:EAV 物化（ensure 回填）+ 索引子查询
        // 迁移可重测：先移除白名单列与索引（SQLite 3.35+ 支持 DROP COLUMN）
        db.execute_batch("DROP INDEX IF EXISTS idx_events_logon_type;").ok();
        let has_col: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('events') WHERE name = 'logon_type'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if has_col > 0 {
            db.execute_batch("ALTER TABLE events DROP COLUMN logon_type;").ok();
        }
        let t2 = std::time::Instant::now();
        ensure_event_data_columns(&db).expect("生成列迁移");
        let backfill_ms = t2.elapsed().as_millis();
        let t3 = std::time::Instant::now();
        let eav_hit: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM events WHERE event_id IN (4624,4625)                  AND event_record_id IN (SELECT event_record_id FROM event_data_fields                  WHERE key = 'LogonType' AND value_text IN ('2','4','10','11','12'))",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let eav_ms = t3.elapsed().as_millis();

        eprintln!(
            "[probe] sqlite={ver} 基线={base}({base_ms}ms) json_extract={hit}({json_ms}ms)              迁移={backfill_ms}ms 生成列查询={eav_hit}({eav_ms}ms)"
        );
        assert_eq!(hit, eav_hit, "两种方案结果必须一致");
    }

    /// 源头宽表抽取验证（#[ignore]）：解析 baseline-evtx 的 Security.evtx，
    /// 打印 parser 抽取的 logon_type 值分布（应为字符串化的数字）。
    #[test]
    #[ignore]
    fn test_probe_baseline_source_extraction() {
        let path = "E:/Code/evet/evtx-parity-test/baseline-evtx/Security.evtx";
        if !std::path::Path::new(path).exists() {
            eprintln!("[skip] baseline-evtx 不存在: {path}");
            return;
        }
        let mut parser = evtx_tools_core::parser::open_evtx(path, 0).unwrap();
        let mut dist: std::collections::BTreeMap<String, usize> = Default::default();
        let mut total = 0usize;
        let mut with_lt = 0usize;
        for rec in evtx_tools_core::parser::iter_events(&mut parser, "Security.evtx".into()) {
            let Ok((ev, _)) = rec else { continue };
            total += 1;
            if let Some(lt) = &ev.logon_type {
                *dist.entry(lt.clone()).or_default() += 1;
                with_lt += 1;
            }
        }
        eprintln!("[probe] baseline Security 解析={total} 带logon_type={with_lt} 分布={dist:?}");
        assert!(with_lt > 0, "4624/4625 应抽出 LogonType");
    }

    /// 分页性能复现（#[ignore]）：big-evtx Security.db（8.1GB）模拟 GUI 翻页，
    /// 计时 query_events（sort event_record_id DESC，offset 递增，含/无筛选）。
    #[test]
    #[ignore]
    fn test_probe_paging_perf() {
        let path = "E:/Code/evet/evtx-parity-test/big-evtx/Security.evtx-analysis/Security.db";
        if !std::path::Path::new(path).exists() {
            eprintln!("[skip] big-evtx 不存在");
            return;
        }
        for offset in [0usize, 100, 200] {
            let t = std::time::Instant::now();
            let r = query_events(EventsQuery {
                db_path: path.to_string(),
                offset,
                limit: 100,
                sort_field: Some("event_record_id".to_string()),
                sort_order: Some("desc".to_string()),
                filters: None,
            })
            .unwrap();
            eprintln!("[probe] 无筛选 offset={offset} rows={} 耗时={:?}", r.events.len(), t.elapsed());
        }
        let t = std::time::Instant::now();
        let r = query_events(EventsQuery {
            db_path: path.to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("desc".to_string()),
            filters: Some(EventsFilters {
                event_ids: Some("4624,4625".to_string()),
                event_data_fields: Some(vec![EventDataFieldFilter {
                    field: "LogonType".to_string(),
                    values: ["2", "4", "10", "11", "12"].iter().map(|s| s.to_string()).collect(),
                }]),
                ..Default::default()
            }),
        })
        .unwrap();
        eprintln!("[probe] 账户登录预设 offset=0 rows={} total={} 耗时={:?}", r.events.len(), r.total, t.elapsed());
    }

    #[test]
    fn test_query_filter_options_groups_and_counts() {
        let (_dir, db_path) = create_test_db();
        let opts = query_filter_options(&db_path.to_string_lossy().to_string()).unwrap();
        let pa = opts
            .providers
            .iter()
            .find(|o| o.value == "Security-Auditing")
            .expect("provider 下拉应含 Security-Auditing");
        assert_eq!(pa.count, 2);
        assert!(opts.providers.len() >= 4);
        let sec = opts
            .channels
            .iter()
            .find(|o| o.value == "Security")
            .expect("channel 下拉应含 Security");
        assert_eq!(sec.count, 2);
        // user_name 为 NULL 的行（事件 2）应被跳过
        assert_eq!(opts.users.iter().filter(|o| o.value == "SYSTEM").count(), 1);
        assert_eq!(opts.users.len(), 4);
        // keywords_name 只有一条非空（事件 3 的「审核成功」；事件 1 的「审核失败」在 keywords 原始列）
        assert_eq!(opts.keywords.len(), 1);
        assert_eq!(opts.keywords[0].value, "审核成功");
    }

    #[test]
    fn test_query_events_search_text() {
        let (_dir, db_path) = create_test_db();
        // Search for "登录" — matches messages on events 1 & 3
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: Some(EventsFilters {
                search_text: Some("登录".to_string()),
                search_mode: None,
                levels: None,
                time_start: None,
                time_end: None,
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 2, "should find 2 events with '登录'");
        assert!(result.events.iter().all(|e| e.event_id == Some(4624) || e.event_id == Some(4625)));
    }

    #[test]
    fn test_query_events_time_range() {
        let (_dir, db_path) = create_test_db();
        // Events after 08:30
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: Some(EventsFilters {
                search_text: None,
                search_mode: None,
                levels: None,
                time_start: Some("2026-07-10T09:00:00Z".to_string()),
                time_end: None,
                ..Default::default()
            }),
        })
        .unwrap();
        assert_eq!(result.total, 2, "should have 2 events after 09:00");
        assert_eq!(result.events[0].event_id, Some(7036));
    }

    #[test]
    fn test_query_events_invalid_sort_column() {
        let (_dir, db_path) = create_test_db();
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 100,
            sort_field: Some("password_hash".to_string()),
            sort_order: None,
            filters: None,
        });
        assert!(result.is_err(), "invalid sort column should be rejected");
        assert!(
            result.unwrap_err().contains("不允许的排序列"),
            "error message should mention invalid column"
        );
    }

    #[test]
    fn test_query_events_limit_clamping() {
        let (_dir, db_path) = create_test_db();
        // Limit 0 → clamp to 1
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 0,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: None,
        })
        .unwrap();
        assert_eq!(result.events.len(), 1, "limit 0 should clamp to 1");

        // Limit 1000 → clamp to 500 (but only 5 events exist)
        let result2 = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 1000,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: None,
        })
        .unwrap();
        assert_eq!(result2.events.len(), 5, "should return all 5 events");
    }

    // ── get_event_detail tests ──

    #[test]
    fn test_get_event_detail_existing() {
        let (_dir, db_path) = create_test_db();
        let detail = get_event_detail(db_path.to_string_lossy().to_string(), 1).unwrap();
        assert_eq!(detail.event_record_id, 1);
        assert_eq!(detail.event_id, Some(4625));
        assert_eq!(detail.provider_name.as_deref(), Some("Security-Auditing"));
        assert_eq!(detail.level, Some(2));
        assert_eq!(detail.level_name.as_deref(), Some("错误"));
        assert_eq!(detail.task_category.as_deref(), Some("登录"));
        assert_eq!(detail.channel.as_deref(), Some("Security"));
        assert_eq!(detail.computer.as_deref(), Some("PC-1"));
        assert_eq!(detail.user_name.as_deref(), Some("Administrator"));
        assert_eq!(detail.process_id, Some(4));
        assert_eq!(detail.thread_id, Some(123));
        assert!(detail.message.as_deref().unwrap().contains("Administrator"));
        assert!(detail.event_data.as_deref().unwrap().contains("admin"));
        assert!(detail.raw_xml.is_none());
        assert!(detail.provider_guid.is_none());
        assert!(detail.activity_id.is_none());
        assert!(detail.related_activity_id.is_none());
    }

    #[test]
    fn test_get_event_detail_nonexistent() {
        let (_dir, db_path) = create_test_db();
        let result = get_event_detail(db_path.to_string_lossy().to_string(), 999);
        assert!(result.is_err(), "nonexistent event should error");
    }

    #[test]
    fn test_get_event_detail_all_fields() {
        let (_dir, db_path) = create_test_db();
        let detail = get_event_detail(db_path.to_string_lossy().to_string(), 3).unwrap();
        assert_eq!(detail.event_record_id, 3);
        assert_eq!(detail.event_id, Some(4624));
        assert_eq!(detail.level, Some(0));
        assert_eq!(detail.level_name.as_deref(), Some("信息"));
        assert_eq!(detail.severity.as_deref(), Some("信息"));
        assert_eq!(detail.task_category.as_deref(), Some("登录"));
        assert_eq!(detail.keywords_name.as_deref(), Some("审核成功"));
        assert_eq!(detail.user_name.as_deref(), Some("SYSTEM"));
        assert_eq!(detail.user_sid.as_deref(), Some("S-1-5-18"));
        assert_eq!(detail.process_id, Some(4));
        assert_eq!(detail.thread_id, Some(789));
    }

    // ── Integration test against the user's real setup.db ──

    const USER_SETUP_DB: &str = "F:/test-cli/patch_DESKTOP-7T8SD61_20260629_1737/EventLogs/setup.evtx-analysis/setup.db";

    #[test]
    fn test_real_setup_db_query_events_returns_message() {
        let db_path = std::path::Path::new(USER_SETUP_DB);
        if !db_path.exists() {
            eprintln!("SKIP: setup DB not found");
            return;
        }

        let result = query_events(EventsQuery {
            db_path: USER_SETUP_DB.to_string(),
            offset: 0,
            limit: 30,
            sort_field: None,
            sort_order: None,
            filters: None,
        }).unwrap();

        let msg_count = result.events.iter().filter(|e| e.message.is_some()).count();
        eprintln!("setup.db: total={}, first_page={}, with_message={}", result.total, result.events.len(), msg_count);
    }

    #[test]
    fn test_real_setup_db_get_event_detail_returns_message() {
        let db_path = std::path::Path::new(USER_SETUP_DB);
        if !db_path.exists() {
            eprintln!("SKIP: setup DB not found");
            return;
        }

        let conn = rusqlite::Connection::open(USER_SETUP_DB).expect("open");
        let row: Result<(i64, Option<String>), _> = conn.query_row(
            "SELECT event_record_id, message FROM events WHERE message IS NOT NULL LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1).ok())),
        );

        match row {
            Ok((eid, msg)) => {
                eprintln!("setup.db: found eid={} msg.len={:?}", eid, msg.as_ref().map(|s| s.len()));
                let detail = get_event_detail(USER_SETUP_DB.to_string(), eid).expect("get_event_detail");
                assert!(detail.message.is_some(), "setup.db: message should be Some");
                eprintln!("setup.db: get_event_detail returned message.len={:?}", detail.message.as_ref().map(|s| s.len()));
            }
            Err(e) => {
                eprintln!("setup.db: NO events with message! err={}", e);
            }
        }
    }

    // ── TDD Cycle 1: Verify evtx-tools-core is available ──
    #[test]
    fn test_evtx_tools_core_parser_import() {
        // This test verifies that evtx-tools-core replaces hotech-evtx-core.
        // It must NOT compile until the Cargo.toml dependency is updated.
        use evtx_tools_core::parser::open_evtx;
        let result = open_evtx("/nonexistent/file.evtx", 1);
        assert!(result.is_err(), "should fail on nonexistent file");
        let err = result.unwrap_err();
        assert!(err.contains("failed to open"), "error should mention open failure");
    }

    // ── TDD Cycle 4: Verify parsed output against user's real EVTX files ──
    #[test]
    fn test_parse_f_testcli_setup_evtx_verify_output() {
        let evtx_path = "F:/test-cli/patch_DESKTOP-7T8SD61_20260629_1737/EventLogs/setup.evtx";
        let real_path = std::path::Path::new(evtx_path);
        if !real_path.exists() {
            eprintln!("SKIP: setup.evtx not found at {}", evtx_path);
            return;
        }

        // Parse to temp DB
        let output_dir = std::env::temp_dir().join(format!(
            "evtx_verify_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let event_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let cb: Arc<dyn Fn(&str, usize, usize) + Send + Sync> = {
            let counter = event_count.clone();
            Arc::new(move |_phase: &str, current: usize, _total: usize| {
                counter.store(current, std::sync::atomic::Ordering::SeqCst);
            })
        };
        let result = parse_evtx_to_db(
            evtx_path,
            &output_dir.to_string_lossy(),
            &[],
            None::<&str>,
            false,
            cb,
        );
        assert!(result.is_ok(), "parse should succeed: {:?}", result);

        let event_count = event_count.load(std::sync::atomic::Ordering::SeqCst);
        assert!(event_count > 0, "should have parsed at least 1 event, got {}", event_count);

        // Verify DB was created and data is queryable
        let db_stem = std::path::Path::new(evtx_path)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "events".to_string());
        let db_path = output_dir.join(format!("{}.db", db_stem));
        assert!(db_path.exists(), "DB file should exist");

        // Query events and check basic structure
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total as usize, event_count, "count should match");

        // Verify column exists (event_time, not timestamp)
        let col_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('events') WHERE name='event_time'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(col_count, 1, "events table should have event_time column");

        // Verify the structured query functions work
        let result = query_events(EventsQuery {
            db_path: db_path.to_string_lossy().to_string(),
            offset: 0,
            limit: 10,
            sort_field: Some("event_record_id".to_string()),
            sort_order: Some("asc".to_string()),
            filters: None,
        }).unwrap();
        assert_eq!(result.total, total as usize, "query_events total should match");
        assert!(!result.events.is_empty(), "should have events");
        assert!(result.events[0].event_record_id > 0, "event_record_id should be set");

        let _ = std::fs::remove_dir_all(&output_dir);
    }

    // ── Integration test against the user's real Security.db ──
    //
    // Verifies that `get_event_detail` returns the `message` field when the
    // database has it.  The path points to the user's test data at
    // F:/test-cli/patch_DESKTOP-7T8SD61_20260629_1737.

    const USER_SECURITY_DB: &str = "F:/test-cli/patch_DESKTOP-7T8SD61_20260629_1737/EventLogs/Security.evtx-analysis/Security.db";

    #[test]
    fn test_real_db_query_events_returns_message() {
        let db_path = std::path::Path::new(USER_SECURITY_DB);
        if !db_path.exists() {
            eprintln!("SKIP: user test DB not found at {}", USER_SECURITY_DB);
            return;
        }

        // Query first page — default sort is event_record_id DESC
        let result = query_events(EventsQuery {
            db_path: USER_SECURITY_DB.to_string(),
            offset: 0,
            limit: 50,
            sort_field: None,
            sort_order: None,
            filters: None,
        })
        .unwrap();

        assert!(result.total > 0, "DB should have events");
        eprintln!("total events: {}", result.total);
        eprintln!("first page: {} events", result.events.len());

        // At least some events in the first page should have a message
        let events_with_msg: Vec<_> = result
            .events
            .iter()
            .filter(|e| e.message.is_some())
            .collect();
        eprintln!(
            "events with message in first page: {}/{}",
            events_with_msg.len(),
            result.events.len()
        );

        assert!(
            !events_with_msg.is_empty(),
            "no events in first page have a message — this is the bug the user reports"
        );
    }

    #[test]
    fn test_real_db_get_event_detail_returns_message() {
        let db_path = std::path::Path::new(USER_SECURITY_DB);
        if !db_path.exists() {
            eprintln!("SKIP: user test DB not found at {}", USER_SECURITY_DB);
            return;
        }

        // Find one event_record_id that definitely has message data
        // by querying the table directly.
        let conn = rusqlite::Connection::open(USER_SECURITY_DB)
            .expect("open user DB");
        let (eid, msg): (i64, Option<String>) = conn
            .query_row(
                "SELECT event_record_id, message FROM events WHERE message IS NOT NULL LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1).ok())),
            )
            .expect("query for event with message");

        eprintln!("found event_record_id={} with message.len={:?}", eid, msg.as_ref().map(|s| s.len()));

        // Now call get_event_detail — this is what the frontend does
        let detail = get_event_detail(USER_SECURITY_DB.to_string(), eid)
            .expect("get_event_detail should succeed");

        eprintln!(
            "detail.message is_some={}",
            detail.message.is_some()
        );

        assert!(
            detail.message.is_some(),
            "get_event_detail returned message=None for event_record_id={}, \
             but the DB has message data!  This is the root cause.",
            eid
        );
        assert!(
            !detail.message.as_deref().unwrap_or("").is_empty(),
            "message should not be empty"
        );
        eprintln!("message preview: {:?}", &detail.message.as_deref().unwrap_or("")[..80.min(detail.message.as_deref().map_or(0, |s| s.len()))]);
    }

    // ── Phase 4: stats & scenario queries ──

    /// 合成统计库:7 张 stat_* 表 + events + 一张场景表。
    fn stats_test_db(path: &std::path::Path) {
        let conn = rusqlite::Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE events (event_record_id INTEGER);
             CREATE TABLE stat_severity (level INTEGER, severity TEXT, count INTEGER);
             CREATE TABLE stat_channel (channel TEXT, count INTEGER);
             CREATE TABLE stat_source (provider_name TEXT, count INTEGER);
             CREATE TABLE stat_computer (computer TEXT, count INTEGER);
             CREATE TABLE stat_event_id (event_id INTEGER, provider_name TEXT, count INTEGER);
             CREATE TABLE stat_hourly (hour_bucket TEXT, count INTEGER);
             INSERT INTO stat_severity VALUES (2, '错误', 30), (3, '警告', 10);
             INSERT INTO stat_channel VALUES ('Security', 25), ('System', 15);
             INSERT INTO stat_source VALUES ('Svc', 40);
             INSERT INTO stat_computer VALUES ('PC-1', 40);
             INSERT INTO stat_event_id VALUES (7036, 'Svc', 12);
             INSERT INTO stat_hourly VALUES ('2026-10-02 10', 5);
             CREATE TABLE security_events (event_id INTEGER, message TEXT);
             INSERT INTO security_events VALUES (4624, 'logon');",
        )
        .unwrap();
    }

    fn temp_subdir(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "evtx_p4_{}_{}_{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn test_query_event_stats_synthetic() {
        let dir = temp_subdir("stats");
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("a.db");
        stats_test_db(&db);

        let stats = query_event_stats(&db.to_string_lossy()).unwrap();
        assert!(stats.has_stats);
        assert_eq!(stats.severity[0].name, "错误");
        assert_eq!(stats.severity[0].count, 30);
        assert_eq!(stats.channel[0].name, "Security");
        assert_eq!(stats.source[0].name, "Svc");
        assert_eq!(stats.computer[0].name, "PC-1");
        assert_eq!(stats.event_id[0].event_id, 7036);
        assert_eq!(stats.event_id[0].provider_name.as_deref(), Some("Svc"));
        assert_eq!(stats.hourly[0].hour_bucket, "2026-10-02 10");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_event_stats_missing_tables() {
        let dir = temp_subdir("nostats");
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("empty.db");
        drop(rusqlite::Connection::open(&db).unwrap());

        let stats = query_event_stats(&db.to_string_lossy()).unwrap();
        assert!(!stats.has_stats, "旧库无 stat 表 → has_stats=false");
        assert!(stats.severity.is_empty() && stats.event_id.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_scenario_tables_excludes_events_and_stats() {
        let dir = temp_subdir("scen");
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("a.db");
        stats_test_db(&db);

        let tables = query_scenario_tables(&db.to_string_lossy()).unwrap();
        let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["security_events"], "events 与 stat_* 必须被排除");
        assert_eq!(tables[0].row_count, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_query_scenario_data_rows_and_rejects_unsafe() {
        let dir = temp_subdir("scendata");
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("a.db");
        stats_test_db(&db);

        let data = query_scenario_data(&db.to_string_lossy(), "security_events", 50).unwrap();
        assert_eq!(data.columns, vec!["event_id", "message"]);
        assert_eq!(data.rows, vec![vec!["4624".to_string(), "logon".to_string()]]);

        // 注入面:非法标识符、内部表之外的伪造名都被拒
        assert!(
            query_scenario_data(&db.to_string_lossy(), "events; DROP TABLE events--", 10)
                .is_err()
        );
        assert!(query_scenario_data(&db.to_string_lossy(), "no_such_table", 10).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_parse_evtx_to_db_with_xml_populates_raw_xml() {
        let manifest_dir = env!("CARGO_MANIFEST_DIR");
        let evtx_path = format!(
            "{}/../../../crates/data/test-dataset/evtx/\
             DE_WinEventLogSvc_Crash_System_7036.evtx",
            manifest_dir
        );
        if !std::path::Path::new(&evtx_path).exists() {
            eprintln!("SKIP: fixture missing at {}", evtx_path);
            return;
        }

        let output_dir = temp_subdir("withxml");
        let result = parse_evtx_to_db(
            &evtx_path,
            &output_dir.to_string_lossy(),
            &[],
            None::<&str>,
            true,
            Arc::new(|_: &str, _: usize, _: usize| {}),
        );
        assert!(result.is_ok(), "with_xml parse should succeed: {:?}", result);

        let db_path = output_dir.join("DE_WinEventLogSvc_Crash_System_7036.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let populated: i64 = conn
            .query_row("SELECT COUNT(*) FROM events WHERE raw_xml IS NOT NULL", [], |r| r.get(0))
            .unwrap();
        assert!(populated > 0, "with_xml=true 时 raw_xml 必须有值");
        let _ = std::fs::remove_dir_all(&output_dir);
    }

    // ── 手动性能探针:统计事件数(计数遍)对解析速度的影响 ──

    #[test]
    fn test_progress_heartbeat_emits_and_stops() {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        use std::time::Duration;

        let record = |events: Arc<std::sync::Mutex<Vec<(String, usize, usize)>>>| {
            move |phase: &str, c: usize, t: usize| {
                events.lock().unwrap().push((phase.to_string(), c, t));
            }
        };

        // 阶段一:parsing_seen=false → 心跳全发 preparing
        let events: Arc<std::sync::Mutex<Vec<(String, usize, usize)>>> =
            Arc::new(std::sync::Mutex::new(Vec::new()));
        let cb: ParseProgressCallback = Arc::new(record(Arc::clone(&events)));
        let stop = Arc::new(AtomicBool::new(false));
        let hb = spawn_progress_heartbeat(
            cb,
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicU64::new(0)),
            Arc::clone(&stop),
            Duration::from_millis(20),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(70));
        stop.store(true, Ordering::Relaxed);
        hb.join().unwrap();
        let ev = events.lock().unwrap().clone();
        assert!(!ev.is_empty(), "心跳必须发出事件");
        assert!(
            ev.iter().all(|(p, _, _)| p == "preparing"),
            "parsing_seen=false → 全 preparing,实得 {ev:?}"
        );

        // 阶段二:解析事件出现后 → 心跳按最新状态发 parsing(同态,前端不跳变)
        let events2: Arc<std::sync::Mutex<Vec<(String, usize, usize)>>> =
            Arc::new(std::sync::Mutex::new(Vec::new()));
        let cb2: ParseProgressCallback = Arc::new(record(Arc::clone(&events2)));
        let seen = Arc::new(AtomicBool::new(true));
        let last = Arc::new(AtomicU64::new(42));
        let stop2 = Arc::new(AtomicBool::new(false));
        let hb2 = spawn_progress_heartbeat(
            cb2,
            seen,
            last,
            Arc::clone(&stop2),
            Duration::from_millis(20),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(70));
        stop2.store(true, Ordering::Relaxed);
        hb2.join().unwrap();
        let ev2 = events2.lock().unwrap().clone();
        assert!(
            !ev2.is_empty()
                && ev2.iter().all(|(p, c, _)| p == "parsing" && *c == 42),
            "parsing_seen=true → 心跳按 last_processed 发 parsing,实得 {ev2:?}"
        );
    }

    // 运行:cargo test --release bench_count_pass_impact -- --ignored --nocapture
    // 数据:E:/Code/evet/evtx-parity-test/big-evtx(1GB Security + 53MB system)+
    //       v9 消息库。②=当前 GUI 流程(生产路径已砍计数遍,此处等于③+薄壳);
    // ①的 count_evtx_events 是迁移期两遍结构的遗直,仅供本探针对比 before/after。

    /// 计数遍(迁移期两遍结构的遗直,生产路径已砍;仅供本探针测量 before 数据)。
    fn count_evtx_events(path: &str) -> Result<usize, String> {
        let mut p = parser::open_evtx(path, 0).map_err(|e| format!("打开 EVTX 失败: {}", e))?;
        let mut count = 0usize;
        for result in parser::iter_raw_json_values(&mut p) {
            match result {
                Ok(_) => count += 1,
                Err(e) => eprintln!("跳过事件计数错误: {}", e),
            }
        }
        Ok(count)
    }

    #[test]
    #[ignore]
    fn bench_count_pass_impact() {
        const BIG_DIR: &str = "E:/Code/evet/evtx-parity-test/big-evtx";
        const MSG_DB: &str =
            "E:/Code/evet/evtx-parity-test/msgdb/hotech-msg-Windows_10_Education-25H2-26220.9343.db";
        if !std::path::Path::new(BIG_DIR).is_dir() || !std::path::Path::new(MSG_DB).exists() {
            eprintln!("SKIP: bench data missing");
            return;
        }

        for name in ["system", "Security"] {
            let evtx = format!("{BIG_DIR}/{name}.evtx");
            if !std::path::Path::new(&evtx).exists() {
                eprintln!("SKIP: missing {evtx}");
                continue;
            }

            let out = std::env::temp_dir().join(format!("bench_count_{name}_{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&out);
            std::fs::create_dir_all(&out).unwrap();

            // ① 计数遍单独计时(迁移期遗留路径,生产已移除)
            let t = std::time::Instant::now();
            let total = count_evtx_events(&evtx).unwrap();
            let count_secs = t.elapsed().as_secs_f64();

            // ② 当前 GUI 流程(parse_evtx_to_db:已无计数遍)
            let t = std::time::Instant::now();
            let cb: ParseProgressCallback = Arc::new(|_: &str, _: usize, _: usize| {});
            parse_evtx_to_db(
                &evtx,
                &out.to_string_lossy(),
                &[],
                Some(MSG_DB),
                false,
                cb,
            )
            .unwrap();
            let full_secs = t.elapsed().as_secs_f64();

            // ③ 纯管线(无计数遍),其余配置与 parse_evtx_to_db 一致
            let db_path = out.join(format!("{}.db", name));
            let t = std::time::Instant::now();
            let config = evtx_tools_core::pipeline::PipelineConfig {
                input_path: evtx.clone(),
                target_lang: "zh-CN".to_string(),
                threads: 4, // 与生产配置一致（R39 甜点，过订阅基准失真）
                with_xml: false,
                shard: 0,
                batch_size: 0,
                msg_db_path: Some(MSG_DB.to_string()),
                output_db_path: Some(db_path.to_string_lossy().to_string()),
                output_csv_path: None,
                write_stats: true,
                defer_indexes: true, // 与生产路径一致（R47）
                router: SceneRouter::new(vec![]),
                on_progress: Some(Arc::new(|_: u64| {})),
                cancel: None,
            };
            let piped = evtx_tools_core::pipeline::run(config).unwrap();
            let pipe_secs = t.elapsed().as_secs_f64();

            eprintln!(
                "[bench {name}] total={total}(pipeline={}) count_pass={count_secs:.2}s \
                 pipeline={pipe_secs:.2}s full={full_secs:.2}s \
                 before(①+③≈count+pipe)={:.2}s after(②)={full_secs:.2}s",
                piped.total_events,
                count_secs + pipe_secs,
            );

            let _ = std::fs::remove_dir_all(&out);
        }
    }
}
