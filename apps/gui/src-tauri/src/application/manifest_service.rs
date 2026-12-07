use crate::domain::report::Report;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::collections::HashMap;

/// Global manifest cache. Maps report path (canonicalized) to parsed Report.
pub static MANIFEST_CACHE: LazyLock<Mutex<HashMap<String, Report>>> = LazyLock::new(|| {
    Mutex::new(HashMap::new())
});

// ── Tauri Commands ──

/// Load a fully extracted report by reading report.json from the given root directory.
/// Checks the global manifest cache first; falls back to reading from disk.
#[tauri::command]
pub fn get_manifest(path: &str) -> Result<Report, String> {
    // Try cache first
    if let Ok(canonical) = Path::new(path).canonicalize() {
        let key = canonical.to_string_lossy().to_string();
        if let Ok(cache) = MANIFEST_CACHE.lock() {
            if let Some(report) = cache.get(&key) {
                return Ok(report.clone());
            }
        }
    }

    // Fall back to reading from disk
    let report = get_report(path)?;

    // Write to cache
    if let Ok(canonical) = Path::new(path).canonicalize() {
        if let Ok(mut cache) = MANIFEST_CACHE.lock() {
            cache.insert(canonical.to_string_lossy().to_string(), report.clone());
        }
    }

    Ok(report)
}

/// Read report.json after a manifest cache miss.
pub fn get_report(path: &str) -> Result<Report, String> {
    let report_path = Path::new(path).join("report.json");
    let content = std::fs::read_to_string(&report_path)
        .map_err(|e| format!("无法读取 report.json: {}", e))?;
    serde_json::from_str::<Report>(&content)
        .map_err(|e| format!("解析 report.json 失败: {}", e))
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::report::{ReportSource, ReportSummary};
    use std::collections::HashMap;

    #[test]
    fn reads_winir_v3_skipped_source() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/report/winir-v3");
        let report = get_manifest(path).expect("load WinIR v3 report");
        assert_eq!(report.sources[0].badge, -1);
        assert_eq!(report.summary.skipped, 1);
    }

    // ── Helpers ──

    struct TempDir {
        path: std::path::PathBuf,
    }

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "report_test_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir { path: dir }
        }

        fn path(&self) -> &std::path::Path {
            &self.path
        }

        fn write_json(&self, relative: &str, content: &str) {
            let full = self.path.join(relative);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&full, content).unwrap();
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn sample_report_json() -> String {
        r#"{
            "config_name": "base-windows",
            "time": "2026-06-23T11:21:50+08:00",
            "total_seconds": 5.4561116,
            "summary": { "total": 8, "passed": 8, "failed": 0, "skipped": 0 },
            "sources": [
                {
                    "path": "system/sysinfo.json",
                    "module": "system-info",
                    "label": "系统信息",
                    "render": "json-table",
                    "badge": 0,
                    "duration": 0.0027258,
                    "summary": "OS: Windows 10 Enterprise"
                },
                {
                    "path": "system/procList.csv",
                    "module": "process-tree",
                    "label": "进程列表",
                    "render": "csv-table",
                    "badge": 0,
                    "duration": 1.3346372,
                    "summary": "643 processes"
                },
                {
                    "path": "event/System.evtx",
                    "module": "event-log",
                    "label": "事件日志",
                    "render": "evtx-view",
                    "badge": 0,
                    "duration": 0.0272683,
                    "summary": "exported System"
                }
            ],
            "variables": {
                "baseDir": "base",
                "max_days": 15,
                "output_dir": "./base_20260623_112145"
            }
        }"#.to_string()
    }

    // ── Cycle 1: Report struct deserialization ──

    #[test]
    fn test_deserialize_full_report() {
        let report: Report = serde_json::from_str(&sample_report_json()).unwrap();
        assert_eq!(report.config_name, "base-windows");
        assert_eq!(report.time, "2026-06-23T11:21:50+08:00");
        assert!((report.total_seconds - 5.4561116).abs() < 1e-6);
        assert!(report.error.is_none());

        assert_eq!(report.summary.total, 8);
        assert_eq!(report.summary.passed, 8);
        assert_eq!(report.summary.failed, 0);
        assert_eq!(report.summary.skipped, 0);

        assert_eq!(report.sources.len(), 3);

        let src0 = &report.sources[0];
        assert_eq!(src0.path, "system/sysinfo.json");
        assert_eq!(src0.module, "system-info");
        assert_eq!(src0.label, "系统信息");
        assert_eq!(src0.render, "json-table");
        assert_eq!(src0.badge, 0);
        assert!(src0.summary.is_some());
        assert!(src0.error.is_none());

        let src1 = &report.sources[1];
        assert_eq!(src1.path, "system/procList.csv");
        assert_eq!(src1.module, "process-tree");
        assert_eq!(src1.badge, 0);

        let src2 = &report.sources[2];
        assert_eq!(src2.path, "event/System.evtx");
        assert_eq!(src2.module, "event-log");
        assert_eq!(src2.render, "evtx-view");

        assert_eq!(report.variables.get("baseDir").unwrap(), "base");
        assert_eq!(report.variables.get("max_days").unwrap(), 15);
    }

    #[test]
    fn test_deserialize_report_with_error() {
        let json = r#"{
            "config_name": "test",
            "time": "2026-01-01T00:00:00Z",
            "total_seconds": 1.0,
            "error": "something went wrong",
            "summary": { "total": 5, "passed": 3, "failed": 2, "skipped": 0 },
            "sources": [],
            "variables": {}
        }"#;
        let report: Report = serde_json::from_str(json).unwrap();
        assert_eq!(report.error, Some("something went wrong".to_string()));
        assert_eq!(report.summary.failed, 2);
    }

    #[test]
    fn test_deserialize_source_with_optional_error() {
        let json = r#"{
            "path": "test.err",
            "module": "test",
            "label": "错误模块",
            "render": "text-view",
            "badge": 1,
            "duration": 0.5,
            "error": "采集失败"
        }"#;
        let src: ReportSource = serde_json::from_str(json).unwrap();
        assert_eq!(src.badge, 1);
        assert_eq!(src.error, Some("采集失败".to_string()));
        assert!(src.summary.is_none());
    }

    #[test]
    fn test_deserialize_invalid_json_returns_error() {
        let result: Result<Report, _> = serde_json::from_str("not valid json");
        assert!(result.is_err());
    }

    #[test]
    fn test_deserialize_missing_required_field_returns_error() {
        let json = r#"{
            "config_name": "test",
            "time": "2026-01-01T00:00:00Z"
        }"#;
        let result: Result<Report, _> = serde_json::from_str(json);
        assert!(result.is_err());
    }

    // Cycle 2/3（peek_report 目录/ZIP 读取）已随 peek_report 命令删除（2026-10-02，
    // task-17：零前端调用；zip 场景由 load_archive→get_manifest 路径覆盖）。

    // ── Cycle 4: get_report (load from extracted directory) ──

    #[test]
    fn test_get_report_from_directory() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let report = get_report(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(report.config_name, "base-windows");
    }

    #[test]
    fn test_get_report_from_nonexistent_path_returns_error() {
        let result = get_report("Z:\\nonexistent_report_dir_xyzzy");
        assert!(result.is_err());
    }

    // Cycle 5（read_source_file）已随命令删除（2026-10-02，task-17：copy-view 只消费
    // report.json 的 files 元数据，前端零调用）；路径穿越防护仍由算子侧
    // resolve_within_root 门禁覆盖（operators/mod.rs::path_traversal_tests）。

    // ── Cycle 6: Serialization round-trip ──

    #[test]
    fn test_report_serialize_roundtrip() {
        let report: Report = serde_json::from_str(&sample_report_json()).unwrap();
        let json = serde_json::to_string_pretty(&report).unwrap();
        let report2: Report = serde_json::from_str(&json).unwrap();
        assert_eq!(report, report2);
    }

    // ── Integration test with real test data ──

    #[test]
    fn test_e2e_get_report_from_real_test_data_full_structure() {
        let test_path = r"F:\test-cli\base_20260623_112145";
        if !std::path::Path::new(test_path).exists() {
            eprintln!("SKIP: test data not found at {}", test_path);
            return;
        }

        // 原 e2e_peek_report 用例（2026-10-02 task-17）：peek_report 删除后改走 get_report，
        // 夹具断言（真实采集数据的报告结构）原样保留。
        let report = get_report(test_path).unwrap();

        // Verify report structure matches the known test data
        assert_eq!(report.config_name, "");
        assert_eq!(report.summary.total, 8);
        assert_eq!(report.summary.passed, 8);
        assert_eq!(report.summary.failed, 0);
        assert_eq!(report.sources.len(), 8);

        // Verify key sources
        let sysinfo = &report.sources[0];
        assert_eq!(sysinfo.path, "system/sysinfo.json");
        assert_eq!(sysinfo.module, "system-info");
        assert_eq!(sysinfo.label, "系统信息");
        assert_eq!(sysinfo.render, "json-table");
        assert!(sysinfo.summary.as_deref().unwrap_or("").contains("Windows"));

        let evtx_sources: Vec<_> = report.sources.iter()
            .filter(|s| s.module == "event-log")
            .collect();
        assert_eq!(evtx_sources.len(), 4, "should have 4 EVTX sources");

        // Verify variables
        assert_eq!(report.variables.get("baseDir").and_then(|v| v.as_str()), Some("base"));
        assert_eq!(report.variables.get("max_days").and_then(|v| v.as_i64()), Some(15));
    }

    // test_e2e_read_source_file_from_real_test_data 已随 read_source_file 删除
    // （2026-10-02 task-17：断言的是环境文件可读性而非本仓代码）。

    #[test]
    fn test_e2e_get_report_from_real_test_data() {
        let test_path = r"F:\test-cli\base_20260623_112145";
        if !std::path::Path::new(test_path).exists() {
            eprintln!("SKIP: test data not found at {}", test_path);
            return;
        }

        let report = get_report(test_path).unwrap();
        assert_eq!(report.sources.len(), 8);
        assert!(report.total_seconds > 0.0);
    }

    // ── Cycle 7: get_manifest with cache ──

    #[test]
    fn test_get_manifest_reads_from_disk_on_first_call() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let report = get_manifest(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(report.config_name, "base-windows");
        assert_eq!(report.sources.len(), 3);
    }

    #[test]
    fn test_get_manifest_returns_cached_on_second_call() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        // First call populates cache
        let report1 = get_manifest(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(report1.config_name, "base-windows");

        // Manually verify cache has the key
        let canonical = std::path::Path::new(dir.path()).canonicalize().unwrap();
        let key = canonical.to_string_lossy().to_string();
        {
            let cache = crate::application::lock::lock_recover(&MANIFEST_CACHE);
            let cached = cache.get(&key);
            assert!(cached.is_some(), "cache should contain the key after get_manifest");
            assert_eq!(cached.unwrap().config_name, "base-windows");
        }

        // Second call should hit cache
        let report2 = get_manifest(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(report2.config_name, "base-windows");
    }

    #[test]
    fn test_get_manifest_nonexistent_path_returns_error() {
        let result = get_manifest("Z:\\nonexistent_report_dir_xyzzy");
        assert!(result.is_err());
    }

    #[test]
    fn test_get_manifest_returns_same_as_get_report() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let from_manifest = get_manifest(dir.path().to_str().unwrap()).unwrap();
        let from_report = get_report(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(from_manifest, from_report);
    }

    #[test]
    fn test_get_manifest_ignores_unrelated_cache_entries() {
        // 每个测试用独立 TempDir → 独立 canonical key，因此全局缓存里其它测试留下的条目
        // 不影响本测试的读取。
        //
        // ⚠️ **不要在这里清空整个 MANIFEST_CACHE**（即对它调用 `.clear()`）：该缓存是进程级全局，
        // 并行测试下清空会踩掉并发用例刚写入的条目。2026-09-18 用 `--test-threads=32` 稳定复现：
        // 4 个 "cached.is_some()" 断言（`archive_service` ×2、`manifest_service` ×2）偶发失败，
        // 元凶就是这里原本的 clear()。
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let report = get_manifest(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(report.config_name, "base-windows");
    }

    #[test]
    fn test_report_serialize_skips_optional_none() {
        let report = Report {
            config_name: "test".to_string(),
            time: "2026-01-01T00:00:00Z".to_string(),
            total_seconds: 1.0,
            error: None,
            summary: ReportSummary { total: 0, passed: 0, failed: 0, skipped: 0 },
            sources: vec![],
            variables: HashMap::new(),
            schema_version: None,
            target: None,
        };
        let json = serde_json::to_string(&report).unwrap();
        // error field should not appear when None
        assert!(!json.contains("\"error\""));
        // EPI v2 可选键同为 None 时省略（宽容档：v1 形态零噪声）
        assert!(!json.contains("\"schema_version\""));
        assert!(!json.contains("\"target\""));
    }
}
