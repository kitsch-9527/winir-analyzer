//! Stage-05 对拍探针（新侧）：evtx 解析管道 → `out/parity/evtx/new/`
//!
//! 运行：`cargo test --lib parity_probe_evtx`（随常规测试自动触发）
//! 输出 schema（与旧侧逐字段一致）：
//!   <fixture>.dump.json     = {"table_info":[names],"rows":[[...]]}（SELECT * ORDER BY event_record_id）或 {"error"}
//!   <fixture>.q_all.json    = query_events 全量投影（event_time→timestamp 重命名映射）
//!   <fixture>.q_page.json   = offset=5, limit=10
//! 样本来源见 tests/fixtures/README.md（本机 Sysdiag System.evtx，68KB；公开样本待人工接入）。

use std::fs;
use std::path::Path;

use crate::application::evtx_analysis::{parse_evtx_to_db, query_events, EventsQuery};

fn main_repo() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("manifest ancestors")
        .to_path_buf()
}

fn write_json(dir: &Path, name: &str, value: serde_json::Value) {
    fs::create_dir_all(dir).expect("create out dir");
    fs::write(dir.join(name), serde_json::to_string(&value).expect("serialize")).expect("write json");
}

/// 逻辑 dump：schema 列名 + 全部行（按 event_record_id 排序），不比文件字节。
fn dump_db(db_path: &Path) -> Result<serde_json::Value, String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT * FROM events ORDER BY event_record_id ASC")
        .map_err(|e| e.to_string())?;
    let col_names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows: Vec<serde_json::Value> = Vec::new();
    let mut rows_iter = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows_iter.next().map_err(|e| e.to_string())? {
        let mut arr: Vec<serde_json::Value> = Vec::new();
        for i in 0..col_names.len() {
            let v: rusqlite::types::Value = row.get(i).map_err(|e| e.to_string())?;
            arr.push(match v {
                rusqlite::types::Value::Null => serde_json::Value::Null,
                rusqlite::types::Value::Integer(n) => serde_json::json!(n),
                rusqlite::types::Value::Real(f) => serde_json::json!(f),
                rusqlite::types::Value::Text(s) => serde_json::json!(s),
                rusqlite::types::Value::Blob(b) => serde_json::json!(b),
            });
        }
        rows.push(serde_json::Value::Array(arr));
    }
    Ok(serde_json::json!({ "table_info": col_names, "rows": rows }))
}

/// query_events 结果统一映射 event_time → timestamp（迁移中的字段改名，见 handoff）。
fn query_projected(db_path: &str, offset: usize, limit: usize) -> Result<serde_json::Value, String> {
    let result = query_events(EventsQuery {
        db_path: db_path.to_string(),
        offset,
        limit,
        sort_field: Some("event_record_id".to_string()),
        sort_order: Some("asc".to_string()),
        filters: None,
    })?;
    let mut v = serde_json::to_value(&result).map_err(|e| e.to_string())?;
    if let Some(events) = v.get_mut("events").and_then(|e| e.as_array_mut()) {
        for ev in events {
            if let Some(obj) = ev.as_object_mut() {
                if let Some(t) = obj.remove("event_time") {
                    obj.insert("timestamp".to_string(), t);
                }
            }
        }
    }
    Ok(v)
}

fn run_fixture(name: &str, evtx: &Path, out_dir: &Path, work_root: &Path) {
    let parse_dir = work_root.join(format!("{}_analysis", name));
    let count_cb: std::sync::Arc<dyn Fn(&str, usize, usize) + Send + Sync> =
        std::sync::Arc::new(|_: &str, _: usize, _: usize| {});
    match parse_evtx_to_db(
        &evtx.to_string_lossy().to_string(),
        &parse_dir.to_string_lossy().to_string(),
        &[],
        None::<&str>,
        false,
        count_cb,
    ) {
        Ok(_) => {}
        Err(e) => {
            write_json(out_dir, &format!("{}.dump.json", name), serde_json::json!({ "error": e }));
            return;
        }
    }

    let stem = evtx.file_stem().unwrap().to_string_lossy().to_string();
    let db_path = parse_dir.join(format!("{}.db", stem));

    match dump_db(&db_path) {
        Ok(v) => write_json(out_dir, &format!("{}.dump.json", name), v),
        Err(e) => write_json(out_dir, &format!("{}.dump.json", name), serde_json::json!({ "error": e })),
    }

    let db_str = db_path.to_string_lossy().to_string();
    match query_projected(&db_str, 0, 50) {
        Ok(v) => write_json(out_dir, &format!("{}.q_all.json", name), v),
        Err(e) => write_json(out_dir, &format!("{}.q_all.json", name), serde_json::json!({ "error": e })),
    }
    match query_projected(&db_str, 5, 10) {
        Ok(v) => write_json(out_dir, &format!("{}.q_page.json", name), v),
        Err(e) => write_json(out_dir, &format!("{}.q_page.json", name), serde_json::json!({ "error": e })),
    }
}

#[test]
fn parity_probe_evtx_new_side() {
    let repo = main_repo();
    let large_dir = repo.join("tests/fixtures/large");
    let out_dir = std::env::var("PARITY_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("out/parity/evtx/new"));

    if !large_dir.exists() {
        eprintln!("parity probe: large fixtures dir missing, skipped");
        return;
    }

    for (name, path) in [
        ("system-public.evtx", large_dir.join("system-public.evtx")),
        ("System.evtx", large_dir.join("System.evtx")),
    ] {
        if path.exists() {
            let work = std::env::temp_dir().join(format!("parity_evtx_new_{}_{}", name, std::process::id()));
            run_fixture(name, &path, &out_dir, &work);
            let _ = fs::remove_dir_all(&work);
        }
    }

    // 坏样本：两侧都应报可读错误
    let bad = large_dir.join("bad-truncated.evtx");
    if bad.exists() {
        let work = std::env::temp_dir().join(format!("parity_evtx_new_bad_{}", std::process::id()));
        run_fixture("bad-truncated.evtx", &bad, &out_dir, &work);
        let _ = fs::remove_dir_all(&work);
    }
}
