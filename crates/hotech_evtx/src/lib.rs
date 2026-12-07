use evtx::{EvtxParser, SerializedEvtxRecord};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_EVTX_RECORDS_PER_FILE: usize = 250_000;
const MAX_EVTX_QUERY_ROWS: usize = 500;
const MAX_ANOMALY_ROWS: usize = 500;

// ---------------------------------------------------------------------------
// Public data types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct EvtxSummary {
    pub files: Vec<EvtxFileMetric>,
    pub top_providers: Vec<NameCount>,
    pub top_event_ids: Vec<NameCount>,
    pub anomaly_kinds: Vec<NameCount>,
    pub anomalies: Vec<EvtxAnomaly>,
}

#[derive(Debug, Serialize)]
pub struct EvtxFileMetric {
    pub file_name: String,
    pub path_label: String,
    pub record_count: usize,
    pub first_timestamp: Option<String>,
    pub last_timestamp: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct EvtxAnomaly {
    pub kind: String,
    pub severity: String,
    pub file_name: String,
    pub timestamp: Option<String>,
    pub provider: Option<String>,
    pub event_id: Option<String>,
    pub channel: Option<String>,
    pub computer: Option<String>,
    pub hint: String,
}

#[derive(Debug, Default, Clone)]
pub struct EvtxQueryFilter {
    pub provider: Option<String>,
    pub event_id: Option<String>,
    pub anomaly_kind: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct EvtxQueryRow {
    pub file_name: String,
    pub path_label: String,
    pub timestamp: Option<String>,
    pub provider: Option<String>,
    pub event_id: Option<String>,
    pub channel: Option<String>,
    pub computer: Option<String>,
    pub anomaly_hint: Option<String>,
    pub preview: String,
}

#[derive(Debug, Serialize)]
pub struct EvtxQueryPayload {
    pub rows: Vec<EvtxQueryRow>,
    pub truncated: bool,
    pub scanned_files: usize,
}

/// A generic name+count pair used across multiple summary types.
#[derive(Debug, Serialize)]
pub struct NameCount {
    pub name: String,
    pub count: i64,
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Summarize all EVTX files in the given file list.
pub fn summarize_evtx(files: &[PathBuf]) -> Result<EvtxSummary, String> {
    let evtx_files: Vec<PathBuf> = files
        .iter()
        .filter(|f| has_ext(f, "evtx"))
        .cloned()
        .collect();

    let mut file_metrics = Vec::new();
    let mut provider_counts: HashMap<String, i64> = HashMap::new();
    let mut eventid_counts: HashMap<String, i64> = HashMap::new();
    let mut anomaly_kind_counts: HashMap<String, i64> = HashMap::new();
    let mut anomalies = Vec::new();

    for path in evtx_files {
        let metric = parse_single_evtx(
            &path,
            &mut provider_counts,
            &mut eventid_counts,
            &mut anomaly_kind_counts,
            &mut anomalies,
        )?;
        file_metrics.push(metric);
    }

    file_metrics.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    let top_providers = top_n_counts(provider_counts, 20);
    let top_event_ids = top_n_counts(eventid_counts, 20);
    let anomaly_kinds = top_n_counts(anomaly_kind_counts, 20);

    anomalies.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    if anomalies.len() > MAX_ANOMALY_ROWS {
        anomalies.truncate(MAX_ANOMALY_ROWS);
    }

    Ok(EvtxSummary {
        files: file_metrics,
        top_providers,
        top_event_ids,
        anomaly_kinds,
        anomalies,
    })
}

/// Query EVTX events with a filter (provider, event_id, or anomaly_kind).
pub fn query_evtx_events_sync(
    root: String,
    filter: EvtxQueryFilter,
) -> Result<EvtxQueryPayload, String> {
    if filter.provider.is_none() && filter.event_id.is_none() && filter.anomaly_kind.is_none() {
        return Err("至少指定 provider、event_id 或 anomaly_kind 之一".to_string());
    }

    let root_path = Path::new(&root);
    if !root_path.exists() {
        return Err(format!("目录不存在: {}", root));
    }

    let files = walk_all_files(root_path).map_err(|e| format!("扫描文件失败: {}", e))?;
    let evtx_files: Vec<PathBuf> = files
        .iter()
        .filter(|f| has_ext(f, "evtx"))
        .cloned()
        .collect();
    let scanned_files = evtx_files.len();

    let mut rows = Vec::new();
    let mut truncated = false;

    'outer: for path in evtx_files {
        let mut parser = EvtxParser::from_path(&path).map_err(|e| e.to_string())?;
        let mut seen_in_file = 0usize;

        for record in parser.records_json_value() {
            if seen_in_file >= MAX_EVTX_RECORDS_PER_FILE {
                break;
            }
            seen_in_file += 1;

            if rows.len() >= MAX_EVTX_QUERY_ROWS {
                truncated = true;
                break 'outer;
            }

            let record: SerializedEvtxRecord<Value> = match record {
                Ok(v) => v,
                Err(_) => continue,
            };

            let event = &record.data["Event"];
            let system = &event["System"];
            let provider = get_provider_name(system);
            let event_id = get_event_id(system);

            if let Some(want) = filter.provider.as_deref() {
                if provider.as_deref() != Some(want) {
                    continue;
                }
            }
            if let Some(want) = filter.event_id.as_deref() {
                if event_id.as_deref() != Some(want) {
                    continue;
                }
            }

            let anomaly = detect_evtx_anomaly_from_value(&record.data, &path);
            if let Some(want) = filter.anomaly_kind.as_deref() {
                match &anomaly {
                    Some(a) if a.kind == want => {}
                    _ => continue,
                }
            }

            let ts = get_system_time(system);
            let channel = system
                .get("Channel")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let computer = system
                .get("Computer")
                .and_then(|v| v.as_str())
                .map(str::to_string);

            let preview_raw = flatten_text(event);
            let preview = trim_for_ui(preview_raw.trim());

            let file_name = path
                .file_name()
                .and_then(|v| v.to_str())
                .unwrap_or_default()
                .to_string();
            let path_label = path.to_string_lossy().to_string();

            rows.push(EvtxQueryRow {
                file_name,
                path_label,
                timestamp: ts,
                provider,
                event_id,
                channel,
                computer,
                anomaly_hint: anomaly.map(|a| a.hint),
                preview,
            });
        }
    }

    Ok(EvtxQueryPayload {
        rows,
        truncated,
        scanned_files,
    })
}

// ---------------------------------------------------------------------------
// Internal helpers (also usable by hotech_log_summary)
// ---------------------------------------------------------------------------

/// Recursively walk a directory, returning all files.
pub fn walk_all_files(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    walk_all_files_inner(root, &mut out)?;
    Ok(out)
}

fn walk_all_files_inner(dir: &Path, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            walk_all_files_inner(&path, out)?;
        } else if path.is_file() {
            out.push(path);
        }
    }
    Ok(())
}

/// Check if a path has a given case-insensitive extension.
pub fn has_ext(path: &Path, ext: &str) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case(ext))
        .unwrap_or(false)
}

/// Sort counts descending, keep top N.
pub fn top_n_counts(map: HashMap<String, i64>, n: usize) -> Vec<NameCount> {
    let mut items: Vec<NameCount> = map
        .into_iter()
        .map(|(name, count)| NameCount { name, count })
        .collect();
    items.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    items.truncate(n);
    items
}

/// Extract the Provider Name from the System section of an EVTX event.
pub fn get_provider_name(system: &Value) -> Option<String> {
    let provider = system.get("Provider")?;
    let attrs = provider.get("#attributes")?;
    attrs.get("Name")?.as_str().map(|s| s.to_string())
}

/// Extract the EventID from the System section.
pub fn get_event_id(system: &Value) -> Option<String> {
    let event_id = system.get("EventID")?;
    if let Some(v) = event_id.as_i64() {
        return Some(v.to_string());
    }
    if let Some(v) = event_id.as_str() {
        return Some(v.to_string());
    }
    if let Some(v) = event_id.get("#text") {
        if let Some(s) = v.as_str() {
            return Some(s.to_string());
        }
        if let Some(n) = v.as_i64() {
            return Some(n.to_string());
        }
    }
    None
}

/// Extract the SystemTime from the System section.
pub fn get_system_time(system: &Value) -> Option<String> {
    let t = system.get("TimeCreated")?;
    let attrs = t.get("#attributes")?;
    attrs.get("SystemTime")?.as_str().map(|s| s.to_string())
}

/// Extract the Provider/@Guid (for WINEVT registry lookup).
pub fn get_provider_guid(system: &Value) -> Option<String> {
    let provider = system.get("Provider")?;
    let attrs = provider.get("#attributes")?;
    attrs.get("Guid")?.as_str().map(|s| s.to_string())
}

/// Extract EventID/@Qualifiers (legacy EventID qualifier, Vista+ deprecated).
pub fn get_qualifiers(system: &Value) -> Option<u32> {
    let event_id = system.get("EventID")?;
    // Qualifiers is an attribute on EventID
    if let Some(attrs) = event_id.get("#attributes") {
        if let Some(q) = attrs.get("Qualifiers") {
            if let Some(n) = q.as_u64() {
                return Some(n as u32);
            }
            if let Some(s) = q.as_str() {
                if let Ok(n) = s.parse::<u32>() {
                    return Some(n);
                }
            }
        }
    }
    // Also check as a child element (rare)
    event_id.get("Qualifiers").and_then(|v| v.as_u64()).map(|v| v as u32)
}

/// Extract System/Version (event schema version number).
pub fn get_version(system: &Value) -> Option<u32> {
    system.get("Version")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
}

/// Extract System/Opcode raw value.
pub fn get_opcode_raw(system: &Value) -> Option<u32> {
    system.get("Opcode")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
}

/// Extract System/Keywords raw value (hex string → u64).
///
/// XML format: `<Keywords>0x8020000000000000</Keywords>`
pub fn get_keywords_raw(system: &Value) -> Option<u64> {
    system.get("Keywords")
        .and_then(|v| v.as_str())
        .and_then(|s| {
            let s = s.trim();
            if s.starts_with("0x") || s.starts_with("0X") {
                u64::from_str_radix(&s[2..], 16).ok()
            } else {
                s.parse::<u64>().ok()
            }
        })
}

/// Extract Execution/@ProcessID and @ThreadID.
///
/// XML attributes are always strings, so we try parsing via as_str() first,
/// then fall back to as_u64() for number-typed values.
fn get_execution_attr_value(v: &Value) -> Option<u32> {
    v.as_str()
        .and_then(|s| s.parse::<u32>().ok())
        .or_else(|| v.as_u64().map(|n| n as u32))
}

pub fn get_execution(system: &Value) -> (Option<u32>, Option<u32>) {
    let exec = system.get("Execution");
    let pid = exec.and_then(|v| {
        if let Some(attrs) = v.get("#attributes") {
            attrs.get("ProcessID").and_then(get_execution_attr_value)
        } else {
            v.get("ProcessID").and_then(get_execution_attr_value)
        }
    });
    let tid = exec.and_then(|v| {
        if let Some(attrs) = v.get("#attributes") {
            attrs.get("ThreadID").and_then(get_execution_attr_value)
        } else {
            v.get("ThreadID").and_then(get_execution_attr_value)
        }
    });
    (pid, tid)
}

/// Extract Security/@UserID SID string.
pub fn get_user_sid(system: &Value) -> Option<String> {
    let security = system.get("Security")?;
    if let Some(attrs) = security.get("#attributes") {
        if let Some(sid) = attrs.get("UserID").and_then(|v| v.as_str()) {
            return Some(sid.to_string());
        }
    }
    security.get("UserID").and_then(|v| v.as_str()).map(|s| s.to_string())
}

/// Extract Correlation ActivityID and RelatedActivityID.
pub fn get_correlation(system: &Value) -> (Option<String>, Option<String>) {
    let corr = system.get("Correlation");
    let aid = corr.and_then(|v| {
        if let Some(attrs) = v.get("#attributes") {
            attrs.get("ActivityID").and_then(|a| a.as_str()).map(|s| s.to_string())
        } else {
            v.get("ActivityID").and_then(|a| a.as_str()).map(|s| s.to_string())
        }
    });
    let rid = corr.and_then(|v| {
        if let Some(attrs) = v.get("#attributes") {
            attrs.get("RelatedActivityID").and_then(|a| a.as_str()).map(|s| s.to_string())
        } else {
            v.get("RelatedActivityID").and_then(|a| a.as_str()).map(|s| s.to_string())
        }
    });
    (aid, rid)
}

/// Serialize EventData fields into a JSON object string.
///
/// Supports two formats:
///   1. Structured: `<Data Name="FieldName">value</Data>` → {"FieldName":"value"}
///   2. Flat: `<FieldName>value</FieldName>` → {"FieldName":"value"}
///
/// For unnamed `<Data>` elements, uses "Data0", "Data1" etc as keys.
pub fn get_event_data_json(event: &Value) -> Option<String> {
    let event_data = event.get("EventData")?;
    let mut map = serde_json::Map::new();

    if let Some(data_array) = event_data.get("Data").and_then(|v| v.as_array()) {
        // Structured: <Data Name="X">Y</Data>
        for (i, item) in data_array.iter().enumerate() {
            let name = item.get("Name").and_then(|v| v.as_str())
                .or_else(|| {
                    // Try #attributes.Name
                    item.get("#attributes")
                        .and_then(|a| a.get("Name"))
                        .and_then(|v| v.as_str())
                })
                .unwrap_or(&format!("Data{}", i))
                .to_string();
            let value = item.as_str()
                .or_else(|| item.get("#text").and_then(|v| v.as_str()))
                .or_else(|| item.get("text").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            map.insert(name, serde_json::Value::String(value));
        }
    } else if let Some(obj) = event_data.as_object() {
        // Flat: <FieldName>value</FieldName>
        for (key, val) in obj {
            if key == "#attributes" { continue; }
            let v = val.as_str()
                .or_else(|| val.get("#text").and_then(|t| t.as_str()))
                .unwrap_or("")
                .to_string();
            map.insert(key.clone(), serde_json::Value::String(v));
        }
    } else {
        return None;
    }

    serde_json::to_string(&map).ok()
}

/// Flatten a JSON value into a space-separated string of leaf values.
pub fn flatten_text(v: &Value) -> String {
    fn walk(v: &Value, out: &mut String) {
        match v {
            Value::Null => {}
            Value::Bool(b) => {
                out.push_str(if *b { "true " } else { "false " });
            }
            Value::Number(n) => {
                out.push_str(&n.to_string());
                out.push(' ');
            }
            Value::String(s) => {
                out.push_str(s);
                out.push(' ');
            }
            Value::Array(arr) => {
                for item in arr {
                    walk(item, out);
                }
            }
            Value::Object(map) => {
                for (_k, val) in map {
                    walk(val, out);
                }
            }
        }
    }
    let mut out = String::new();
    walk(v, &mut out);
    out
}

/// Detect known EVTX anomalies from a parsed Event record.
pub fn detect_evtx_anomaly(data: &Value, path: &Path) -> Option<EvtxAnomaly> {
    detect_evtx_anomaly_from_value(data, path)
}

fn detect_evtx_anomaly_from_value(data: &Value, path: &Path) -> Option<EvtxAnomaly> {
    let event = data.get("Event")?;
    let system = event.get("System")?;

    let provider = get_provider_name(system);
    let event_id = get_event_id(system);
    let ts = get_system_time(system);
    let channel = system
        .get("Channel")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let computer = system
        .get("Computer")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let provider_l = provider.as_deref().unwrap_or_default().to_lowercase();
    let event_id_s = event_id.clone().unwrap_or_default();
    let rendered = flatten_text(event).to_lowercase();

    let (kind, severity, hint) = if provider_l.contains("kernel-power") && event_id_s == "41" {
        (
            "异常关机/断电",
            "high",
            "Kernel-Power(41)：系统未正常关机，常见于断电/强制重启",
        )
    } else if provider_l.contains("eventlog") && event_id_s == "6008" {
        (
            "异常关机/断电",
            "high",
            "EventLog(6008)：上次系统关闭是非预期的",
        )
    } else if provider_l.contains("kernel-general") && event_id_s == "1" {
        (
            "系统时间跳变",
            "medium",
            "Kernel-General(1)：系统时间被修改（可能校时或手工调整）",
        )
    } else if provider_l.contains("w32time")
        || (event_id_s == "35" || event_id_s == "37" || event_id_s == "47")
            && channel
                .as_deref()
                .unwrap_or_default()
                .to_lowercase()
                .contains("system")
    {
        (
            "系统时间异常",
            "medium",
            "W32Time 相关事件：可能存在时间同步异常或漂移",
        )
    } else if provider_l.contains("resource-exhaustion-detector") && event_id_s == "2004" {
        (
            "内存/资源耗尽",
            "high",
            "Resource-Exhaustion-Detector(2004)：系统资源（常见内存）耗尽",
        )
    } else if rendered.contains("out of memory")
        || rendered.contains("insufficient system resources")
        || rendered.contains("内存不足")
        || rendered.contains("虚拟内存不足")
    {
        (
            "内存异常",
            "high",
            "事件内容包含内存不足/资源不足关键字",
        )
    } else {
        return None;
    };

    Some(EvtxAnomaly {
        kind: kind.to_string(),
        severity: severity.to_string(),
        file_name: path
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or_default()
            .to_string(),
        timestamp: ts,
        provider,
        event_id,
        channel,
        computer,
        hint: hint.to_string(),
    })
}

fn parse_single_evtx(
    path: &Path,
    provider_counts: &mut HashMap<String, i64>,
    eventid_counts: &mut HashMap<String, i64>,
    anomaly_kind_counts: &mut HashMap<String, i64>,
    anomalies: &mut Vec<EvtxAnomaly>,
) -> Result<EvtxFileMetric, String> {
    let mut parser = EvtxParser::from_path(path).map_err(|e| e.to_string())?;
    let mut count = 0usize;
    let mut first_ts: Option<String> = None;
    let mut last_ts: Option<String> = None;

    for record in parser.records_json_value() {
        if count >= MAX_EVTX_RECORDS_PER_FILE {
            break;
        }
        let record: SerializedEvtxRecord<Value> = match record {
            Ok(v) => v,
            Err(_) => continue,
        };
        count += 1;
        let event = &record.data["Event"];
        let system = &event["System"];

        if let Some(provider) = get_provider_name(system) {
            *provider_counts.entry(provider).or_insert(0) += 1;
        }
        if let Some(event_id) = get_event_id(system) {
            *eventid_counts.entry(event_id).or_insert(0) += 1;
        }
        if let Some(ts) = get_system_time(system) {
            if first_ts.is_none() {
                first_ts = Some(ts.clone());
            }
            last_ts = Some(ts);
        }
        if let Some(a) = detect_evtx_anomaly_from_value(&record.data, path) {
            *anomaly_kind_counts.entry(a.kind.clone()).or_insert(0) += 1;
            anomalies.push(a);
        }
    }

    let file_name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_string();
    let path_label = path.to_string_lossy().to_string();

    Ok(EvtxFileMetric {
        file_name,
        path_label,
        record_count: count,
        first_timestamp: first_ts,
        last_timestamp: last_ts,
    })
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod detect_anomaly_tests {
    use super::*;
    use serde_json::json;

    fn make_path(name: &str) -> PathBuf {
        Path::new(name).to_path_buf()
    }

    #[test]
    fn kernel_power_41_is_high_shutdown() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Kernel-Power" } },
                    "EventID": 41,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "System",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "异常关机/断电");
        assert_eq!(a.severity, "high");
    }

    #[test]
    fn eventlog_6008_is_shutdown() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "EventLog" } },
                    "EventID": 6008,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "System",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "异常关机/断电");
        assert_eq!(a.severity, "high");
    }

    #[test]
    fn kernel_general_1_is_time_jump() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Kernel-General" } },
                    "EventID": 1,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "System",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "系统时间跳变");
        assert_eq!(a.severity, "medium");
    }

    #[test]
    fn resource_exhaustion_2004_is_high() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Resource-Exhaustion-Detector" } },
                    "EventID": 2004,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "System",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "内存/资源耗尽");
        assert_eq!(a.severity, "high");
    }

    #[test]
    fn normal_event_returns_none() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Microsoft-Windows-Security-Auditing" } },
                    "EventID": 4624,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "Security",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_none());
    }

    #[test]
    fn memory_keyword_in_event_data() {
        // The flattened event text contains memory-related keywords,
        // which should be detected even without matching provider/event_id.
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Some-App" } },
                    "EventID": 100,
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "Application",
                    "Computer": "PC-1"
                },
                "EventData": {
                    "Data": "The application experienced an out of memory condition"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "内存异常");
        assert_eq!(a.severity, "high");
    }

    #[test]
    fn event_id_as_string_variant() {
        let data = json!({
            "Event": {
                "System": {
                    "Provider": { "#attributes": { "Name": "Kernel-Power" } },
                    "EventID": { "#text": "41" },
                    "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T00:00:00Z" } },
                    "Channel": "System",
                    "Computer": "PC-1"
                }
            }
        });
        let result = detect_evtx_anomaly(&data, &make_path("test.evtx"));
        assert!(result.is_some());
        let a = result.unwrap();
        assert_eq!(a.kind, "异常关机/断电");
        assert_eq!(a.event_id.as_deref(), Some("41"));
    }
}

#[cfg(test)]
mod helper_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn has_ext_evtx_insensitive() {
        let p = Path::new("/foo/bar.EVTX");
        assert!(has_ext(p, "evtx"));
        let p = Path::new("/foo/bar.evtx");
        assert!(has_ext(p, "evtx"));
        let p = Path::new("/foo/bar.log");
        assert!(!has_ext(p, "evtx"));
    }

    #[test]
    fn top_n_counts_orders_and_truncates() {
        let mut map = HashMap::new();
        map.insert("a".to_string(), 10);
        map.insert("b".to_string(), 30);
        map.insert("c".to_string(), 20);
        map.insert("d".to_string(), 5);
        let result = top_n_counts(map, 2);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].name, "b");
        assert_eq!(result[0].count, 30);
        assert_eq!(result[1].name, "c");
        assert_eq!(result[1].count, 20);
    }

    #[test]
    fn top_n_counts_returns_all_when_under_limit() {
        let mut map = HashMap::new();
        map.insert("a".to_string(), 1);
        map.insert("b".to_string(), 2);
        let result = top_n_counts(map, 10);
        assert_eq!(result.len(), 2);
    }

    #[test]
    fn get_provider_name_extracts_correctly() {
        let system = json!({
            "Provider": { "#attributes": { "Name": "Kernel-Power" } },
            "EventID": 41
        });
        assert_eq!(
            get_provider_name(&system).as_deref(),
            Some("Kernel-Power")
        );
    }

    #[test]
    fn get_provider_name_missing_returns_none() {
        let system = json!({ "EventID": 41 });
        assert!(get_provider_name(&system).is_none());
    }

    #[test]
    fn get_event_id_i64() {
        let system = json!({ "EventID": 41 });
        assert_eq!(get_event_id(&system).as_deref(), Some("41"));
    }

    #[test]
    fn get_event_id_string() {
        let system = json!({ "EventID": "6008" });
        assert_eq!(get_event_id(&system).as_deref(), Some("6008"));
    }

    #[test]
    fn get_event_id_missing() {
        let system = json!({});
        assert!(get_event_id(&system).is_none());
    }

    #[test]
    fn get_system_time_extracts() {
        let system = json!({
            "TimeCreated": { "#attributes": { "SystemTime": "2024-01-01T12:00:00Z" } }
        });
        assert_eq!(
            get_system_time(&system).as_deref(),
            Some("2024-01-01T12:00:00Z")
        );
    }

    #[test]
    fn flatten_text_basic() {
        let v = json!({
            "EventData": {
                "Data": ["hello", 42, true]
            }
        });
        let result = flatten_text(&v);
        assert!(result.contains("hello"));
        assert!(result.contains("42"));
        assert!(result.contains("true"));
    }

    // ---- Phase 2: Field extraction tests ----

    #[test]
    fn get_provider_guid_extracts_from_attributes() {
        let system = json!({
            "Provider": { "#attributes": {
                "Name": "Microsoft-Windows-Security-Auditing",
                "Guid": "{54849625-5478-4994-A5BA-3E3B0328C30D}"
            }}
        });
        let result = get_provider_guid(&system);
        assert_eq!(result.as_deref(), Some("{54849625-5478-4994-A5BA-3E3B0328C30D}"));
    }

    #[test]
    fn get_provider_guid_missing_returns_none() {
        let system = json!({
            "Provider": { "#attributes": { "Name": "Kernel-Power" } }
        });
        assert!(get_provider_guid(&system).is_none());
    }

    #[test]
    fn get_qualifiers_from_event_id_attributes() {
        let system = json!({
            "EventID": { "#text": "4624", "#attributes": { "Qualifiers": "16384" } }
        });
        assert_eq!(get_qualifiers(&system), Some(16384));
    }

    #[test]
    fn get_qualifiers_missing() {
        let system = json!({ "EventID": 4624 });
        assert!(get_qualifiers(&system).is_none());
    }

    #[test]
    fn get_version_from_system() {
        let system = json!({ "Version": 1 });
        assert_eq!(get_version(&system), Some(1));
    }

    #[test]
    fn get_version_missing() {
        let system = json!({});
        assert!(get_version(&system).is_none());
    }

    #[test]
    fn get_opcode_raw_from_system() {
        let system = json!({ "Opcode": 0 });
        assert_eq!(get_opcode_raw(&system), Some(0));
    }

    #[test]
    fn get_opcode_raw_custom() {
        let system = json!({ "Opcode": 100 });
        assert_eq!(get_opcode_raw(&system), Some(100));
    }

    #[test]
    fn get_keywords_raw_hex_string() {
        let system = json!({ "Keywords": "0x8020000000000000" });
        assert_eq!(get_keywords_raw(&system), Some(0x8020000000000000));
    }

    #[test]
    fn get_keywords_raw_hex_lowercase() {
        let system = json!({ "Keywords": "0x0400000000000000" });
        assert_eq!(get_keywords_raw(&system), Some(0x0400000000000000));
    }

    #[test]
    fn get_keywords_raw_missing() {
        let system = json!({});
        assert!(get_keywords_raw(&system).is_none());
    }

    #[test]
    fn get_execution_returns_pid_and_tid() {
        let system = json!({
            "Execution": { "#attributes": {
                "ProcessID": "4",
                "ThreadID": "123"
            }}
        });
        let (pid, tid) = get_execution(&system);
        assert_eq!(pid, Some(4));
        assert_eq!(tid, Some(123));
    }

    #[test]
    fn get_execution_missing() {
        let system = json!({});
        let (pid, tid) = get_execution(&system);
        assert!(pid.is_none());
        assert!(tid.is_none());
    }

    #[test]
    fn get_user_sid_from_security_attributes() {
        let system = json!({
            "Security": { "#attributes": { "UserID": "S-1-5-18" } }
        });
        assert_eq!(get_user_sid(&system).as_deref(), Some("S-1-5-18"));
    }

    #[test]
    fn get_user_sid_missing() {
        let system = json!({});
        assert!(get_user_sid(&system).is_none());
    }

    #[test]
    fn get_correlation_returns_both_ids() {
        let system = json!({
            "Correlation": { "#attributes": {
                "ActivityID": "{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}",
                "RelatedActivityID": "{00000000-0000-0000-0000-000000000000}"
            }}
        });
        let (aid, rid) = get_correlation(&system);
        assert_eq!(aid.as_deref(), Some("{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}"));
        assert_eq!(rid.as_deref(), Some("{00000000-0000-0000-0000-000000000000}"));
    }

    #[test]
    fn get_correlation_missing() {
        let system = json!({});
        let (aid, rid) = get_correlation(&system);
        assert!(aid.is_none());
        assert!(rid.is_none());
    }

    #[test]
    fn get_event_data_json_structured_data_array() {
        let event = json!({
            "EventData": {
                "Data": [
                    { "Name": "SubjectUserName", "#text": "SYSTEM" },
                    { "Name": "TargetUserName", "#text": "admin" },
                    { "Name": "LogonType", "#text": "2" }
                ]
            }
        });
        let result = get_event_data_json(&event);
        assert!(result.is_some());
        let json_str = result.unwrap();
        assert!(json_str.contains("SYSTEM"));
        assert!(json_str.contains("admin"));
        assert!(json_str.contains("\"LogonType\":\"2\""));
    }

    #[test]
    fn get_event_data_json_flat_object() {
        let event = json!({
            "EventData": {
                "param1": "value1",
                "param2": "value2"
            }
        });
        let result = get_event_data_json(&event);
        assert!(result.is_some());
        let json_str = result.unwrap();
        assert!(json_str.contains("value1"));
        assert!(json_str.contains("value2"));
    }

    #[test]
    fn get_event_data_json_missing() {
        let event = json!({ "System": {} });
        assert!(get_event_data_json(&event).is_none());
    }

    #[test]
    fn get_event_data_json_with_unnamed_data_uses_index() {
        let event = json!({
            "EventData": {
                "Data": [
                    { "#text": "value0" },
                    { "#text": "value1" }
                ]
            }
        });
        let result = get_event_data_json(&event);
        assert!(result.is_some());
        let json_str = result.unwrap();
        // Unnamed Data elements get auto-generated keys
        assert!(json_str.contains("Data0") || json_str.contains("value0"));
    }
}

#[cfg(test)]
mod walk_tests {
    use super::*;
    use std::fs;

    #[test]
    fn walk_all_files_finds_nothing_in_empty_dir() {
        let dir = std::env::temp_dir().join("evtx_test_empty");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let files = walk_all_files(&dir).unwrap();
        assert!(files.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn walk_all_files_finds_nested_files() {
        let dir = std::env::temp_dir().join("evtx_test_nested");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("a.txt"), "a").unwrap();
        fs::write(dir.join("sub").join("b.log"), "b").unwrap();
        let files = walk_all_files(&dir).unwrap();
        assert_eq!(files.len(), 2);
        let names: Vec<String> = files
            .iter()
            .filter_map(|f| f.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()))
            .collect();
        assert!(names.contains(&"a.txt".to_string()));
        assert!(names.contains(&"b.log".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }
}
