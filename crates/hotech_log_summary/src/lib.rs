use hotech_evtx::{has_ext, walk_all_files, EvtxSummary};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

const MAX_SYSINFO_READ_BYTES: usize = 2 * 1024 * 1024;
const DRVLIST_PREVIEW_ROWS: usize = 24;
const DRIVER_LOG_PREVIEW_LINES: usize = 36;

#[derive(Debug, Serialize)]
pub struct LogSummaryPayload {
    pub inventory: InventorySummary,
    pub endpoint: Option<EndpointSummary>,
    pub center: CenterSummary,
    pub evtx: EvtxSummary,
    pub system: SystemSummary,
}

/// Re-export for callers that still import from hotech_log_summary.
pub use hotech_evtx::NameCount;

/// 从 `system/sysinfo.log`、`drvlist.csv`、`netports.csv` 与可选驱动文本日志抽取的简要信息。
#[derive(Debug, Serialize, Default)]
pub struct SystemSummary {
    pub sysinfo_path: Option<String>,
    pub drvlist_path: Option<String>,
    pub netports_path: Option<String>,
    pub driver_log_path: Option<String>,
    pub hostname: Option<String>,
    pub os_name: Option<String>,
    pub os_version: Option<String>,
    pub boot_time: Option<String>,
    pub driver_header: Vec<String>,
    pub driver_rows: Vec<Vec<String>>,
    pub driver_total_rows: usize,
    pub network_header: Vec<String>,
    pub network_rows: Vec<Vec<String>>,
    pub network_total_rows: usize,
    pub driver_log_lines: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct InventorySummary {
    pub total_files: usize,
    pub log_files: usize,
    pub db_files: usize,
    pub evtx_files: usize,
}

#[derive(Debug, Serialize)]
pub struct EndpointSummary {
    pub db_tables: Vec<DbTableMetric>,
    pub hrlogv3_event_types: Vec<NameCount>,
    pub network_top_apps: Vec<AppTrafficMetric>,
    pub quarantine_samples: Vec<QuarantineSample>,
}

#[derive(Debug, Serialize)]
pub struct DbTableMetric {
    pub db: String,
    pub table: String,
    pub count: i64,
    pub min_ts: Option<i64>,
    pub max_ts: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct AppTrafficMetric {
    pub app_name: String,
    pub tx: i64,
    pub rx: i64,
    pub total: i64,
    pub ts_day: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct QuarantineSample {
    pub file_path: String,
    pub sha1: String,
    pub malware_name: String,
    pub ts: i64,
}

#[derive(Debug, Serialize)]
pub struct CenterSummary {
    pub text_logs: Vec<TextLogMetric>,
    pub error_patterns: Vec<NameCount>,
}

#[derive(Debug, Serialize)]
pub struct TextLogMetric {
    pub file_name: String,
    pub path_label: String,
    pub line_count: usize,
    pub first_line: Option<String>,
    pub last_line: Option<String>,
}

pub fn summarize_logs_sync(root: String) -> Result<LogSummaryPayload, String> {
    let root_path = Path::new(&root);
    if !root_path.exists() {
        return Err(format!("目录不存在: {}", root));
    }

    let files = walk_all_files(root_path).map_err(|e| format!("扫描文件失败: {}", e))?;
    let inventory = summarize_inventory(&files);
    let endpoint = summarize_endpoint(&files).map_err(|e| format!("分析 endpoint 失败: {}", e))?;
    let center = summarize_center_logs(&files).map_err(|e| format!("分析 center 失败: {}", e))?;
    let evtx = hotech_evtx::summarize_evtx(&files).map_err(|e| format!("分析 evtx 失败: {}", e))?;
    let system = summarize_system(&files);

    Ok(LogSummaryPayload {
        inventory,
        endpoint,
        center,
        evtx,
        system,
    })
}

fn summarize_inventory(files: &[PathBuf]) -> InventorySummary {
    let log_files = files
        .iter()
        .filter(|f| has_ext(f, "log") || has_ext(f, "txt"))
        .count();
    let db_files = files.iter().filter(|f| has_ext(f, "db")).count();
    let evtx_files = files.iter().filter(|f| has_ext(f, "evtx")).count();
    InventorySummary {
        total_files: files.len(),
        log_files,
        db_files,
        evtx_files,
    }
}

fn summarize_endpoint(files: &[PathBuf]) -> Result<Option<EndpointSummary>, String> {
    // 企业版采集根目录多为 esendpoint；个人版对应 sysdiag（与配置 esendpoint60 一致）
    let log_db = find_file_like_any(files, "log.db", &["esendpoint", "sysdiag"]);
    let applog_db = find_file_like_any(files, "applog.db", &["esendpoint", "sysdiag"]);
    let quarantine_db = find_file_like_any(files, "quarantineex.db", &["esendpoint", "sysdiag"]);

    if log_db.is_none() && applog_db.is_none() && quarantine_db.is_none() {
        return Ok(None);
    }

    let mut db_tables = Vec::new();
    let mut hrlogv3_event_types = Vec::new();
    let mut network_top_apps = Vec::new();
    let mut quarantine_samples = Vec::new();

    if let Some(path) = &log_db {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        for base in ["HrLogV3", "HrLogVNC", "HrTrayMsg"] {
            if let Some(m) = try_read_table_metric(&conn, "log.db", base, "ts") {
                db_tables.push(m);
            }
        }

        if let Some(hr_table) = resolve_table_name(&conn, "HrLogV3") {
            let sql = format!(
                r#"SELECT fname, COUNT(*) as c
                 FROM "{}"
                 GROUP BY fname
                 ORDER BY c DESC
                 LIMIT 20"#,
                hr_table
            );
            if let Ok(mut stmt) = conn.prepare(&sql) {
                let rows = stmt.query_map([], |r| {
                    Ok(NameCount {
                        name: r.get::<_, String>(0)?,
                        count: r.get::<_, i64>(1)?,
                    })
                });
                if let Ok(rows) = rows {
                    for item in rows {
                        if let Ok(nc) = item {
                            hrlogv3_event_types.push(nc);
                        }
                    }
                }
            }
        }
    }

    if let Some(path) = &applog_db {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        if let Some(m) = try_read_table_metric(&conn, "applog.db", "AppRunInfoList", "ts") {
            db_tables.push(m);
        }
        if let Some(m) = try_read_table_metric(&conn, "applog.db", "AppNetInfoList_days", "ts_day") {
            db_tables.push(m);
        }

        if let Some(net_table) = resolve_table_name(&conn, "AppNetInfoList_days") {
            let sql = format!(
                r#"SELECT fn, tx, rx, ts_day
                 FROM "{}"
                 ORDER BY (tx + rx) DESC
                 LIMIT 12"#,
                net_table
            );
            if let Ok(mut stmt) = conn.prepare(&sql) {
                let rows = stmt.query_map([], |r| {
                    let tx = r.get::<_, i64>(1)?;
                    let rx = r.get::<_, i64>(2)?;
                    Ok(AppTrafficMetric {
                        app_name: r.get::<_, String>(0)?,
                        tx,
                        rx,
                        total: tx.saturating_add(rx),
                        ts_day: r.get::<_, Option<i64>>(3)?,
                    })
                });
                if let Ok(rows) = rows {
                    for item in rows {
                        if let Ok(m) = item {
                            network_top_apps.push(m);
                        }
                    }
                }
            }
        }
    }

    if let Some(path) = &quarantine_db {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        if let Some(m) = try_read_table_metric(&conn, "QuarantineEx.db", "FilesV3", "ts") {
            db_tables.push(m);
        }

        if let Some(f_table) = resolve_table_name(&conn, "FilesV3") {
            let sql = format!(
                r#"SELECT fn, sha1, vn, ts
                 FROM "{}"
                 ORDER BY ts DESC
                 LIMIT 10"#,
                f_table
            );
            if let Ok(mut stmt) = conn.prepare(&sql) {
                let rows = stmt.query_map([], |r| {
                    Ok(QuarantineSample {
                        file_path: r.get::<_, String>(0)?,
                        sha1: r.get::<_, String>(1)?,
                        malware_name: r.get::<_, String>(2)?,
                        ts: r.get::<_, i64>(3)?,
                    })
                });
                if let Ok(rows) = rows {
                    for item in rows {
                        if let Ok(s) = item {
                            quarantine_samples.push(s);
                        }
                    }
                }
            }
        }
    }

    Ok(Some(EndpointSummary {
        db_tables,
        hrlogv3_event_types,
        network_top_apps,
        quarantine_samples,
    }))
}

fn sqlite_table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?1",
        [table],
        |_| Ok(()),
    )
    .is_ok()
}

/// 日志库表名在不同版本上可能是 `HrLogV3` 或 `HrLogV3_60` 等，按常见后缀解析。
fn resolve_table_name(conn: &Connection, base: &str) -> Option<String> {
    if !is_safe_sql_identifier(base) {
        return None;
    }
    if sqlite_table_exists(conn, base) {
        return Some(base.to_string());
    }
    for suffix in ["_60", "_20"] {
        let cand = format!("{base}{suffix}");
        if sqlite_table_exists(conn, &cand) {
            return Some(cand);
        }
    }
    let pattern = format!("{base}_%");
    conn.query_row(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?1 ORDER BY name LIMIT 1",
        [&pattern],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

fn is_safe_sql_identifier(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn try_read_table_metric(
    conn: &Connection,
    db_name: &str,
    base_table: &str,
    ts_column: &str,
) -> Option<DbTableMetric> {
    let table = resolve_table_name(conn, base_table)?;
    read_table_metric(conn, db_name, &table, ts_column).ok()
}

fn read_table_metric(
    conn: &Connection,
    db_name: &str,
    table: &str,
    ts_column: &str,
) -> Result<DbTableMetric, String> {
    if !is_safe_sql_identifier(table) || !is_safe_sql_identifier(ts_column) {
        return Err(format!(
            "非法 SQL 标识符（表 {} / 列 {}）",
            table, ts_column
        ));
    }
    let count_sql = format!(r#"SELECT COUNT(*) FROM "{}""#, table);
    let count = conn
        .query_row(&count_sql, [], |r| r.get::<_, i64>(0))
        .map_err(|e| e.to_string())?;

    let range_sql = format!(
        r#"SELECT MIN("{0}"), MAX("{0}") FROM "{1}""#,
        ts_column, table
    );
    let (min_ts, max_ts) = conn
        .query_row(&range_sql, [], |r| {
            Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?))
        })
        .map_err(|e| e.to_string())?;

    Ok(DbTableMetric {
        db: db_name.to_string(),
        table: table.to_string(),
        count,
        min_ts,
        max_ts,
    })
}

fn summarize_center_logs(files: &[PathBuf]) -> Result<CenterSummary, String> {
    let mut selected: Vec<PathBuf> = files
        .iter()
        .filter(|file| has_ext(file, "log"))
        .filter(|file| {
            let full = file.to_string_lossy().to_lowercase();
            full.contains("escenter")
                || full.contains("esendpoint")
                || full.contains("sysdiag")
                || full.contains("worklogs")
                || full.contains("system")
                || full.contains("logs")
        })
        .cloned()
        .collect();

    selected.sort_by(|a, b| a.to_string_lossy().cmp(&b.to_string_lossy()));
    selected.dedup();

    let mut text_logs = Vec::new();
    let mut pattern_counts: BTreeMap<String, i64> = BTreeMap::new();

    for path in selected {
        if let Ok(metric) = summarize_text_log(&path, &mut pattern_counts) {
            text_logs.push(metric);
        }
    }

    let mut error_patterns: Vec<NameCount> = pattern_counts
        .into_iter()
        .map(|(name, count)| NameCount { name, count })
        .collect();
    error_patterns.sort_by(|a, b| b.count.cmp(&a.count));

    Ok(CenterSummary {
        text_logs,
        error_patterns,
    })
}

fn summarize_text_log(
    path: &Path,
    pattern_counts: &mut BTreeMap<String, i64>,
) -> Result<TextLogMetric, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);

    let mut line_count = 0usize;
    let mut first_line: Option<String> = None;
    let mut last_line: Option<String> = None;

    for line in reader.lines() {
        let line = line.map_err(|e| e.to_string())?;
        if first_line.is_none() {
            first_line = Some(trim_for_ui(&line));
        }
        last_line = Some(trim_for_ui(&line));
        line_count += 1;
        collect_pattern(&line, pattern_counts);
    }

    let file_name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_string();
    let path_label = path.to_string_lossy().to_string();

    Ok(TextLogMetric {
        file_name,
        path_label,
        line_count,
        first_line,
        last_line,
    })
}

fn collect_pattern(line: &str, counts: &mut BTreeMap<String, i64>) {
    let lower = line.to_lowercase();
    let key = if lower.contains("connectex") && lower.contains(":3306") {
        Some("DB connect 3306 refused")
    } else if lower.contains("operating system error number 1117") {
        Some("InnoDB OS error 1117")
    } else if lower.contains("connect() failed (10061") {
        Some("Nginx upstream connect 10061")
    } else if lower.contains("the system cannot find the file specified") || line.contains("未找到进程")
    {
        Some("File or process not found")
    } else if lower.contains("error") {
        Some("Other error lines")
    } else {
        None
    };

    if let Some(name) = key {
        let entry = counts.entry(name.to_string()).or_insert(0);
        *entry += 1;
    }
}

fn find_file_like(files: &[PathBuf], file_name: &str, must_include: &str) -> Option<PathBuf> {
    let name_lower = file_name.to_lowercase();
    let include_lower = must_include.to_lowercase();
    files.iter().find_map(|p| {
        let file_ok = p
            .file_name()
            .and_then(|v| v.to_str())
            .map(|s| s.eq_ignore_ascii_case(&name_lower))
            .unwrap_or(false);
        if !file_ok {
            return None;
        }
        let full = p.to_string_lossy().to_lowercase();
        if full.contains(&include_lower) {
            Some(p.clone())
        } else {
            None
        }
    })
}

fn find_file_like_any(files: &[PathBuf], file_name: &str, path_markers: &[&str]) -> Option<PathBuf> {
    for marker in path_markers {
        if let Some(p) = find_file_like(files, file_name, marker) {
            return Some(p);
        }
    }
    None
}

fn find_file_by_name_ci(files: &[PathBuf], name: &str) -> Option<PathBuf> {
    let want = name.to_lowercase();
    files.iter().find_map(|p| {
        p.file_name()
            .and_then(|v| v.to_str())
            .filter(|s| s.to_lowercase() == want)
            .map(|_| p.clone())
    })
}

fn read_file_capped(path: &Path, max_bytes: usize) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() as usize > max_bytes {
        let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; max_bytes];
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        buf.truncate(n);
        Ok(String::from_utf8_lossy(&buf).into_owned())
    } else {
        fs::read_to_string(path).map_err(|e| e.to_string())
    }
}

fn summarize_system(files: &[PathBuf]) -> SystemSummary {
    let mut out = SystemSummary::default();

    if let Some(path) = find_file_by_name_ci(files, "sysinfo.log") {
        out.sysinfo_path = Some(path.to_string_lossy().to_string());
        if let Ok(text) = read_file_capped(&path, MAX_SYSINFO_READ_BYTES) {
            let items = parse_sysinfo_pairs(&text);
            out.hostname = find_sys_pair(&items, &["主机名", "host name"]);
            out.os_name = find_sys_pair(&items, &["os 名称", "os name"]);
            out.os_version = find_sys_pair(
                &items,
                &[
                    "os 版本",
                    "os version",
                    "操作系统版本",
                    "内部版本",
                    "系统版本",
                ],
            );
            out.boot_time = find_sys_pair(&items, &["系统启动时间", "system boot time"]);
        }
    }

    if let Some(path) = find_file_by_name_ci(files, "drvlist.csv") {
        out.drvlist_path = Some(path.to_string_lossy().to_string());
        if let Ok((header, rows, total)) = read_csv_table_preview(&path, DRVLIST_PREVIEW_ROWS) {
            out.driver_header = header;
            out.driver_rows = rows;
            out.driver_total_rows = total;
        }
    }

    if let Some(path) = find_file_by_name_ci(files, "netports.csv") {
        out.netports_path = Some(path.to_string_lossy().to_string());
        if let Ok((header, rows, total)) =
            read_netports_csv_table_preview(&path, DRVLIST_PREVIEW_ROWS)
        {
            out.network_header = header;
            out.network_rows = rows;
            out.network_total_rows = total;
        }
    }

    if let Some(path) = find_driver_related_log(files) {
        out.driver_log_path = Some(path.to_string_lossy().to_string());
        if let Ok(lines) = read_log_lines_preview(&path, DRIVER_LOG_PREVIEW_LINES) {
            out.driver_log_lines = lines;
        }
    }

    out
}

fn find_driver_related_log(files: &[PathBuf]) -> Option<PathBuf> {
    for name in ["drv.log", "driver.log", "drivers.log", "drvlist.log"] {
        if let Some(p) = find_file_by_name_ci(files, name) {
            return Some(p);
        }
    }
    let mut hits: Vec<PathBuf> = files
        .iter()
        .filter(|p| {
            has_ext(p, "log")
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| {
                        let l = s.to_lowercase();
                        l.contains("drv") || l.contains("driver")
                    })
                    .unwrap_or(false)
        })
        .cloned()
        .collect();
    hits.sort_by(|a, b| a.to_string_lossy().cmp(&b.to_string_lossy()));
    hits.into_iter().next()
}

fn read_log_lines_preview(path: &Path, max_lines: usize) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);
    let mut out = Vec::new();
    for line in reader.lines() {
        let line = line.map_err(|e| e.to_string())?;
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        out.push(trim_for_ui(t));
        if out.len() >= max_lines {
            break;
        }
    }
    Ok(out)
}

fn parse_sysinfo_pairs(text: &str) -> Vec<(String, String)> {
    let lines: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();

    let mut out = Vec::new();
    let mut last_owner = String::new();

    for line in lines {
        if let Some((idx, rest)) = parse_indexed_sysinfo_line(&line) {
            let owner = if last_owner.is_empty() {
                "列表项"
            } else {
                last_owner.as_str()
            };
            out.push((format!("{} [{}]", owner, idx), rest));
            continue;
        }

        if let Some((k, v)) = split_sysinfo_kv(&line) {
            last_owner = k.clone();
            out.push((k, v));
        }
    }

    out
}

fn parse_indexed_sysinfo_line(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    let rest = line.strip_prefix('[')?;
    let close = rest.find(']')?;
    let idx_raw = rest[..close].trim();
    if idx_raw.is_empty() {
        return None;
    }
    let mut tail = rest[close + 1..].trim();
    if let Some(s) = tail.strip_prefix(':').or_else(|| tail.strip_prefix('：')) {
        tail = s.trim();
    }
    Some((idx_raw.to_string(), tail.to_string()))
}

fn split_sysinfo_kv(line: &str) -> Option<(String, String)> {
    let t = line.trim();
    if t.is_empty() {
        return None;
    }

    for (i, ch) in t.char_indices() {
        if ch == ':' || ch == '：' {
            let k = t[..i].trim();
            let v = t[i + ch.len_utf8()..].trim();
            if !k.is_empty() {
                return Some((k.to_string(), v.to_string()));
            }
        }
    }

    if let Some(pos) = t.find('=') {
        let k = t[..pos].trim();
        let v = t[pos + 1..].trim();
        if !k.is_empty() {
            return Some((k.to_string(), v.to_string()));
        }
    }

    if let Some(pos) = find_double_space_gap(t) {
        let k = t[..pos].trim_end();
        let v = t[pos..].trim();
        if !k.is_empty() && !v.is_empty() && k.len() <= 160 {
            return Some((k.to_string(), v.to_string()));
        }
    }

    None
}

fn find_double_space_gap(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    for i in 0..b.len().saturating_sub(1) {
        if b[i] == b' ' && b[i + 1] == b' ' {
            return Some(i);
        }
    }
    None
}

fn find_sys_pair(items: &[(String, String)], keys: &[&str]) -> Option<String> {
    let want: Vec<String> = keys.iter().map(|k| k.to_lowercase()).collect();
    for (k, v) in items {
        let kl = k.to_lowercase();
        if want.iter().any(|w| w == &kl) {
            return Some(v.clone());
        }
    }
    None
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                if in_quotes {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                        cur.push('"');
                    } else {
                        in_quotes = false;
                    }
                } else {
                    in_quotes = true;
                }
            }
            ',' if !in_quotes => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            c => cur.push(c),
        }
    }
    out.push(cur.trim().to_string());
    out
}

fn read_csv_table_preview(
    path: &Path,
    max_rows: usize,
) -> Result<(Vec<String>, Vec<Vec<String>>, usize), String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);
    let mut lines = reader.lines();
    let header_line = lines
        .next()
        .ok_or_else(|| "empty csv".to_string())?
        .map_err(|e| e.to_string())?;
    let header = parse_csv_line(header_line.trim());
    let mut rows = Vec::new();
    let mut total = 0usize;
    for line in lines {
        let line = line.map_err(|e| e.to_string())?;
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        total += 1;
        if rows.len() < max_rows {
            rows.push(parse_csv_line(t));
        }
    }
    Ok((header, rows, total))
}

fn normalize_netports_header_key(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

fn is_netports_ipv4_addr_column(key: &str) -> bool {
    matches!(
        key,
        "local" | "remote" | "localaddress" | "localaddr" | "remoteaddress" | "remoteaddr"
            | "foreignaddress" | "localip" | "remoteip"
    )
}

fn netports_has_reversed_localhost_canary(header: &[String], rows: &[Vec<String>]) -> bool {
    let keys: Vec<String> = header.iter().map(|h| normalize_netports_header_key(h)).collect();
    for row in rows {
        for (i, cell) in row.iter().enumerate() {
            let Some(k) = keys.get(i) else {
                break;
            };
            if !is_netports_ipv4_addr_column(k) {
                continue;
            }
            let t = cell.trim();
            if t == "1.0.0.127" || t.starts_with("1.0.0.127:") {
                return true;
            }
        }
    }
    false
}

fn reverse_ipv4_dotted_cell(s: &str) -> Option<String> {
    let t = s.trim();
    let (host, port_suffix) = match t.rfind(':') {
        Some(colon) => {
            let after = &t[colon + 1..];
            if !after.is_empty() && after.chars().all(|c| c.is_ascii_digit()) {
                (&t[..colon], Some(after))
            } else {
                (t, None)
            }
        }
        None => (t, None),
    };
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut oct = [0u8; 4];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() || p.len() > 3 || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n: u32 = p.parse().ok()?;
        if n > 255 {
            return None;
        }
        oct[i] = n as u8;
    }
    let [a, b, c, d] = oct;
    let mut out = format!("{d}.{c}.{b}.{a}");
    if let Some(p) = port_suffix {
        out.push(':');
        out.push_str(p);
    }
    Some(out)
}

fn fix_netports_reversed_ipv4_in_place(header: &[String], rows: &mut [Vec<String>]) {
    if !netports_has_reversed_localhost_canary(header, rows) {
        return;
    }
    let keys: Vec<String> = header.iter().map(|h| normalize_netports_header_key(h)).collect();
    for row in rows.iter_mut() {
        for (i, cell) in row.iter_mut().enumerate() {
            let Some(k) = keys.get(i) else {
                break;
            };
            if !is_netports_ipv4_addr_column(k) {
                continue;
            }
            if let Some(fixed) = reverse_ipv4_dotted_cell(cell) {
                *cell = fixed;
            }
        }
    }
}

fn read_netports_csv_table_preview(
    path: &Path,
    max_rows: usize,
) -> Result<(Vec<String>, Vec<Vec<String>>, usize), String> {
    let (header, mut rows, total) = read_csv_table_preview(path, max_rows)?;
    fix_netports_reversed_ipv4_in_place(&header, &mut rows);
    Ok((header, rows, total))
}

fn trim_for_ui(line: &str) -> String {
    const MAX: usize = 180;
    let mut out = String::new();
    for (idx, ch) in line.chars().enumerate() {
        if idx >= MAX {
            out.push_str("...");
            return out;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod netports_ipv4_fixup_tests {
    use super::{
        fix_netports_reversed_ipv4_in_place, netports_has_reversed_localhost_canary,
        reverse_ipv4_dotted_cell,
    };

    #[test]
    fn reverse_cell_with_port() {
        assert_eq!(
            reverse_ipv4_dotted_cell("1.0.0.127:3306").as_deref(),
            Some("127.0.0.1:3306")
        );
    }

    #[test]
    fn canary_triggers_fixup_for_remote() {
        let header = vec![
            "Protocol".to_string(),
            "Local".to_string(),
            "Remote".to_string(),
        ];
        let mut rows = vec![vec![
            "TCP4".to_string(),
            "1.0.0.127:3306".to_string(),
            "8.0.0.10:443".to_string(),
        ]];
        assert!(netports_has_reversed_localhost_canary(&header, &rows));
        fix_netports_reversed_ipv4_in_place(&header, &mut rows);
        assert_eq!(rows[0][1], "127.0.0.1:3306");
        assert_eq!(rows[0][2], "10.0.0.8:443");
    }

    #[test]
    fn no_canary_no_change() {
        let header = vec!["Local".to_string(), "Remote".to_string()];
        let mut rows = vec![vec![
            "127.0.0.1:3306".to_string(),
            "10.0.0.8:443".to_string(),
        ]];
        assert!(!netports_has_reversed_localhost_canary(&header, &rows));
        fix_netports_reversed_ipv4_in_place(&header, &mut rows);
        assert_eq!(rows[0][0], "127.0.0.1:3306");
        assert_eq!(rows[0][1], "10.0.0.8:443");
    }
}
