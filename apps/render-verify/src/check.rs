use std::path::Path;

use crate::manifest::{Report, ReportSource};

// ── Known renderers ──
// Must stay in sync with apps/gui/src/renderers/renderers.json (RENDERER_DEFS 的元数据源)

pub const KNOWN_RENDERERS: &[&str] = &[
    "csv-table",
    "json-table",
    "text-view",
    "reg-view",
    "evtx-view",
    "folder-view",
    "copy-view",
    "sqlite-view",
    "file-tree-view",
    // B3 G5：process-view 由 planned 转正（registry_version 3，双端实现就位）
    "process-view",
];

// ── Per-source check result ──

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct SourceCheckResult {
    pub index: usize,
    pub path: String,
    pub module: String,
    pub render: String,
    pub label: String,
    pub badge: i32,
    pub has_error_field: bool,
    pub file_status: FileStatus,
    pub data_status: DataStatus,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FileStatus {
    NoPath,        // path is empty
    Exists,        // file exists on disk
    Missing,       // file does not exist
}

#[derive(Debug, Clone)]
pub enum DataStatus {
    NotChecked,
    Ok(String),   // passed — holds brief detail
    Fail(String), // failed — holds error message
}

// ── Menu-level check results ──

#[derive(Debug)]
pub struct MenuCheckResults {
    pub tab_grouping: CheckItem,
    pub label_non_empty: CheckItem,
    pub badge_consistency: CheckItem,
    pub render_mapping: CheckItem,
    pub default_selection: CheckItem,
    pub menu_order: CheckItem,
}

#[derive(Debug)]
pub struct CheckItem {
    pub passed: bool,
    pub detail: String,
}

// ── Top-level result ──

#[derive(Debug)]
pub struct AllCheckResults {
    pub menu: MenuCheckResults,
    pub sources: Vec<SourceCheckResult>,
    pub total_sources: usize,
    pub passed_sources: usize,
    pub failed_sources: usize,
}

// ── Check runner ──

/// Run all checks against a report loaded from the given directory.
pub fn run_all_checks(report: &Report, report_dir: &Path) -> AllCheckResults {
    let menu = run_menu_checks(report);
    let sources = run_source_checks(report, report_dir);

    let total = sources.len();
    let passed = sources.iter().filter(|s| s.data_status.is_okish()).count();
    let failed = total - passed;

    AllCheckResults {
        menu,
        sources,
        total_sources: total,
        passed_sources: passed,
        failed_sources: failed,
    }
}

// ── Menu checks ──

fn run_menu_checks(report: &Report) -> MenuCheckResults {
    MenuCheckResults {
        tab_grouping: check_tab_grouping(report),
        label_non_empty: check_label_non_empty(report),
        badge_consistency: check_badge_consistency(report),
        render_mapping: check_render_mapping(report),
        default_selection: check_default_selection(report),
        menu_order: check_menu_order(report),
    }
}

fn check_tab_grouping(report: &Report) -> CheckItem {
    if report.sources.is_empty() {
        return CheckItem {
            passed: false,
            detail: "没有 source".into(),
        };
    }

    // Group sources by module
    let mut groups: std::collections::BTreeMap<&str, Vec<&ReportSource>> =
        std::collections::BTreeMap::new();
    for src in &report.sources {
        let key = if src.module.is_empty() { "(empty)" } else { &src.module };
        groups.entry(key).or_default().push(src);
    }

    let group_count = groups.len();
    let details: Vec<String> = groups
        .into_iter()
        .map(|(module, list)| format!("{}: {}个", module, list.len()))
        .collect();

    CheckItem {
        passed: true,
        detail: format!("{} 个 Tab 分组 ({})", group_count, details.join(", ")),
    }
}

fn check_label_non_empty(report: &Report) -> CheckItem {
    let empty_labels: Vec<usize> = report
        .sources
        .iter()
        .enumerate()
        .filter(|(_, s)| s.label.is_empty())
        .map(|(i, _)| i + 1)
        .collect();

    if empty_labels.is_empty() {
        CheckItem {
            passed: true,
            detail: format!("全部 {} 个 source 都有非空 label", report.sources.len()),
        }
    } else {
        CheckItem {
            passed: false,
            detail: format!(
                "source #{} label 为空",
                empty_labels
                    .iter()
                    .map(|i| i.to_string())
                    .collect::<Vec<_>>()
                    .join(", #")
            ),
        }
    }
}

fn check_badge_consistency(report: &Report) -> CheckItem {
    let mut issues: Vec<String> = Vec::new();

    for (i, src) in report.sources.iter().enumerate() {
        let idx = i + 1;
        if src.badge == 1 && src.error.is_none() {
            issues.push(format!("#{} badge=1 但无 error 字段", idx));
        }
        if src.badge == 0 && src.error.as_deref().is_some_and(|e| !e.is_empty()) {
            issues.push(format!(
                "#{} badge=0 但有 error 字段: {}",
                idx,
                src.error.as_deref().unwrap_or("")
            ));
        }
    }

    if issues.is_empty() {
        CheckItem {
            passed: true,
            detail: format!("全部 {} 个 source badge 与 error 字段一致", report.sources.len()),
        }
    } else {
        CheckItem {
            passed: false,
            detail: issues.join("; "),
        }
    }
}

fn check_render_mapping(report: &Report) -> CheckItem {
    let unknown: Vec<String> = report
        .sources
        .iter()
        .enumerate()
        .filter(|(_, s)| !s.render.is_empty() && !KNOWN_RENDERERS.contains(&s.render.as_str()))
        .map(|(i, s)| format!("#{}: '{}'", i + 1, s.render))
        .collect();

    if unknown.is_empty() {
        CheckItem {
            passed: true,
            detail: format!(
                "全部 {} 个 source 的 render 值均在已知映射中",
                report.sources.len()
            ),
        }
    } else {
        CheckItem {
            passed: false,
            detail: format!("未知 render 类型: {}", unknown.join(", ")),
        }
    }
}

fn check_default_selection(report: &Report) -> CheckItem {
    if report.sources.is_empty() {
        CheckItem {
            passed: false,
            detail: "无 source，无法选择".into(),
        }
    } else {
        let first = &report.sources[0];
        CheckItem {
            passed: true,
            detail: format!(
                "默认选中 #1: {} ({})",
                first.label,
                if first.module.is_empty() { "(无 module)" } else { &first.module }
            ),
        }
    }
}

fn check_menu_order(report: &Report) -> CheckItem {
    if report.sources.is_empty() {
        return CheckItem {
            passed: false,
            detail: "无 source".into(),
        };
    }

    // Sources are positioned as they appear in the manifest — that IS the intended order.
    // Check that tab groups (non-empty modules) appear contiguously, no interleaving.
    // Empty-module sources are treated as "ungrouped" and do not break contiguity.
    let mut seen = std::collections::HashSet::new();
    let mut last: Option<&str> = None;
    let mut interleaved: Vec<String> = Vec::new();

    for (i, src) in report.sources.iter().enumerate() {
        let m: &str = if src.module.is_empty() { continue } else { &src.module };
        if seen.contains(m) && last != Some(m) {
            interleaved.push(format!("#{} 模块 '{}' 与其他分组交叉", i + 1, m));
        }
        seen.insert(m);
        last = Some(m);
    }

    if interleaved.is_empty() {
        CheckItem {
            passed: true,
            detail: format!("菜单顺序与 sources 数组一致，{} 个 source", report.sources.len()),
        }
    } else {
        CheckItem {
            passed: false,
            detail: interleaved.join("; "),
        }
    }
}

// ── Per-source render checks ──

fn run_source_checks(report: &Report, report_dir: &Path) -> Vec<SourceCheckResult> {
    report
        .sources
        .iter()
        .enumerate()
        .map(|(i, src)| check_one_source(i, src, report_dir))
        .collect()
}

fn check_one_source(index: usize, src: &ReportSource, report_dir: &Path) -> SourceCheckResult {
    let file_status = check_file(&src.path, report_dir);
    let data_status = if file_status == FileStatus::Exists && !src.render.is_empty() {
        check_render_data(&src.render, &src.path, report_dir)
    } else {
        DataStatus::NotChecked
    };

    SourceCheckResult {
        index: index + 1,
        path: src.path.clone(),
        module: if src.module.is_empty() {
            "(空)".into()
        } else {
            src.module.clone()
        },
        render: if src.render.is_empty() {
            "(空)".into()
        } else {
            src.render.clone()
        },
        label: if src.label.is_empty() {
            "(空)".into()
        } else {
            src.label.clone()
        },
        badge: src.badge,
        has_error_field: src.error.is_some(),
        file_status,
        data_status,
    }
}

fn check_file(path: &str, report_dir: &Path) -> FileStatus {
    if path.is_empty() {
        return FileStatus::NoPath;
    }
    let full_path = report_dir.join(path);
    if full_path.exists() {
        FileStatus::Exists
    } else {
        FileStatus::Missing
    }
}

fn check_render_data(render: &str, path: &str, report_dir: &Path) -> DataStatus {
    let full_path = report_dir.join(path);

    match render {
        "csv-table" => check_csv(&full_path),
        "json-table" => check_json(&full_path),
        "text-view" | "reg-view" => check_text(&full_path),
        _ => DataStatus::NotChecked,
    }
}

// ── Deep: CSV check ──

fn check_csv(path: &Path) -> DataStatus {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) => return DataStatus::Fail(format!("读取失败: {}", e)),
    };

    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(&bytes[..]);

    match reader.headers() {
        Ok(headers) => {
            if headers.is_empty() {
                return DataStatus::Fail("CSV 无表头".into());
            }
        }
        Err(e) => return DataStatus::Fail(format!("CSV 表头解析失败: {}", e)),
    }

    let mut row_count = 0usize;
    for result in reader.records() {
        match result {
            Ok(_record) => {
                row_count += 1;
                if row_count >= 10 {
                    // Enough rows to verify structure; skip reading the rest
                    let remaining = reader.records().count();
                    row_count += remaining;
                    break;
                }
            }
            Err(e) => return DataStatus::Fail(format!("第 {} 行解析失败: {}", row_count + 1, e)),
        }
    }

    DataStatus::Ok(format!("CSV 有效: {} 列 x {} 行", reader.headers().map_or(0, |h| h.len()), row_count))
}

// ── Deep: JSON check ──

fn check_json(path: &Path) -> DataStatus {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) => return DataStatus::Fail(format!("读取失败: {}", e)),
    };

    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => return DataStatus::Fail(format!("JSON 解析失败: {}", e)),
    };

    match &value {
        serde_json::Value::Array(arr) => {
            if arr.is_empty() {
                DataStatus::Ok("JSON 数组有效: 0 个元素".into())
            } else if let Some(obj) = arr[0].as_object() {
                DataStatus::Ok(format!("JSON 数组有效: {} 个元素, {} 个字段", arr.len(), obj.len()))
            } else {
                DataStatus::Ok(format!("JSON 数组有效: {} 个元素 (非对象)", arr.len()))
            }
        }
        serde_json::Value::Object(map) => {
            DataStatus::Ok(format!("JSON 对象有效: {} 个字段", map.len()))
        }
        serde_json::Value::Null => DataStatus::Fail("JSON 值为 null".into()),
        _ => DataStatus::Ok("JSON 值有效 (标量)".into()),
    }
}

// ── Shallow: TEXT check ──

fn check_text(path: &Path) -> DataStatus {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) => return DataStatus::Fail(format!("读取失败: {}", e)),
    };

    // Check valid UTF-8
    match std::str::from_utf8(&bytes) {
        Ok(s) => {
            let lines = s.lines().count();
            let preview_len = s.len().min(80);
            let preview = &s[..preview_len];
            DataStatus::Ok(format!("UTF-8 有效: {} 行 ({})", lines, truncate(preview, 50)))
        }
        Err(_) => {
            // Not valid UTF-8 — still OK for binary-ish text content
            // Check if it's valid Windows-1252 or just binary
            let printable = bytes.iter().filter(|&&b| b.is_ascii_graphic() || b == b' ' || b == b'\n' || b == b'\r' || b == b'\t').count();
            let ratio = if bytes.is_empty() { 0.0 } else { printable as f64 / bytes.len() as f64 };
            DataStatus::Ok(format!("非 UTF-8 (可打印字符 {:.0}%)", ratio * 100.0))
        }
    }
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        format!("{}…", &s[..max])
    }
}

// ── Helpers ──

impl DataStatus {
    fn is_okish(&self) -> bool {
        matches!(self, DataStatus::Ok(_) | DataStatus::NotChecked)
    }

    pub fn symbol(&self) -> &str {
        match self {
            DataStatus::Ok(_) => "✅",
            DataStatus::Fail(_) => "❌",
            DataStatus::NotChecked => "—",
        }
    }

    pub fn detail(&self) -> &str {
        match self {
            DataStatus::Ok(d) => d,
            DataStatus::Fail(d) => d,
            DataStatus::NotChecked => "",
        }
    }
}

impl FileStatus {
    pub fn symbol(&self) -> &str {
        match self {
            FileStatus::Exists => "✅",
            FileStatus::Missing => "❌",
            FileStatus::NoPath => "—",
        }
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::load_report;

    struct TestEnv {
        dir: std::path::PathBuf,
    }

    impl TestEnv {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "rv_check_test_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestEnv { dir }
        }

        fn write(&self, relative: &str, content: &str) {
            let full = self.dir.join(relative);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&full, content).unwrap();
        }

        fn write_bytes(&self, relative: &str, content: &[u8]) {
            let full = self.dir.join(relative);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&full, content).unwrap();
        }

        fn report_json(&self) -> String {
            format!(
                r#"{{
                    "config_name": "test",
                    "time": "2026-01-01T00:00:00Z",
                    "total_seconds": 1.0,
                    "summary": {{ "total": 3, "passed": 3, "failed": 0, "skipped": 0 }},
                    "sources": [
                        {{ "path": "data.csv", "module": "stats", "label": "统计", "render": "csv-table", "badge": 0, "duration": 0.1, "summary": "10 rows" }},
                        {{ "path": "data.json", "module": "stats", "label": "JSON", "render": "json-table", "badge": 0, "duration": 0.1 }},
                        {{ "path": "", "module": "registry", "label": "空路径", "render": "", "badge": 1, "duration": 0.0, "error": "not found" }}
                    ],
                    "variables": {{}}
                }}"#
            )
        }

        fn path(&self) -> &std::path::Path {
            &self.dir
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    // ── Menu check tests ──

    #[test]
    fn test_tab_grouping() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_tab_grouping(&report);
        assert!(result.passed, "tab grouping should pass: {}", result.detail);
        assert!(result.detail.contains("2 个 Tab 分组"));
    }

    #[test]
    fn test_tab_grouping_empty() {
        let report = Report {
            config_name: "".into(),
            time: "".into(),
            total_seconds: 0.0,
            error: None,
            summary: crate::manifest::ReportSummary { total: 0, passed: 0, failed: 0, skipped: 0 },
            sources: vec![],
            variables: std::collections::HashMap::new(),
            schema_version: None,
            target: None,
        };
        let result = check_tab_grouping(&report);
        assert!(!result.passed);
    }

    #[test]
    fn test_label_non_empty() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_label_non_empty(&report);
        assert!(result.passed);
    }

    #[test]
    fn test_badge_consistency() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_badge_consistency(&report);
        // source #3 has badge=1 and error="not found" -> ok
        assert!(result.passed, "badge consistency: {}", result.detail);
    }

    #[test]
    fn test_render_mapping() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_render_mapping(&report);
        assert!(result.passed);
    }

    #[test]
    fn test_default_selection() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_default_selection(&report);
        assert!(result.passed);
        assert!(result.detail.contains("统计"));
    }

    #[test]
    fn test_menu_order() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let result = check_menu_order(&report);
        assert!(result.passed);
    }

    // ── Source check tests ──

    #[test]
    fn test_csv_valid() {
        let env = TestEnv::new();
        env.write("test.csv", "name,age\nAlice,30\nBob,25\n");
        let result = check_csv(env.path().join("test.csv").as_path());
        assert!(matches!(result, DataStatus::Ok(_)), "CSV check should pass: {:?}", result);
    }

    #[test]
    fn test_csv_invalid() {
        let env = TestEnv::new();
        // Empty file: CSV parser will fail on headers
        env.write("bad.csv", "");
        let result = check_csv(env.path().join("bad.csv").as_path());
        assert!(matches!(result, DataStatus::Fail(_)));
    }

    #[test]
    fn test_json_valid_array() {
        let env = TestEnv::new();
        env.write("test.json", r#"[{"a": 1, "b": 2}]"#);
        let result = check_json(env.path().join("test.json").as_path());
        assert!(matches!(result, DataStatus::Ok(_)));
    }

    #[test]
    fn test_json_invalid() {
        let env = TestEnv::new();
        env.write("bad.json", "not json");
        let result = check_json(env.path().join("bad.json").as_path());
        assert!(matches!(result, DataStatus::Fail(_)));
    }

    #[test]
    fn test_text_utf8() {
        let env = TestEnv::new();
        env.write("test.txt", "hello\nworld\n");
        let result = check_text(env.path().join("test.txt").as_path());
        assert!(matches!(result, DataStatus::Ok(_)));
        if let DataStatus::Ok(d) = &result {
            assert!(d.contains("UTF-8"), "should detect UTF-8: {}", d);
        }
    }

    #[test]
    fn test_source_checks_csv_deep() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        env.write("data.csv", "col1,col2\nv1,v2\n");
        let report = load_report(env.path()).unwrap();
        let results = run_source_checks(&report, env.path());
        let csv_result = &results[0];
        assert!(matches!(csv_result.file_status, FileStatus::Exists));
        assert!(matches!(csv_result.data_status, DataStatus::Ok(_)), "csv deep: {:?}", csv_result.data_status);
    }

    #[test]
    fn test_source_checks_empty_path() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        let report = load_report(env.path()).unwrap();
        let results = run_source_checks(&report, env.path());
        let empty_result = &results[2]; // third source has empty path
        assert_eq!(empty_result.file_status, FileStatus::NoPath);
        assert!(matches!(empty_result.data_status, DataStatus::NotChecked));
    }

    #[test]
    fn test_source_checks_missing_file() {
        let env = TestEnv::new();
        env.write("report.json", &env.report_json());
        // Don't write data.csv — file will be missing
        let report = load_report(env.path()).unwrap();
        let results = run_source_checks(&report, env.path());
        assert_eq!(results[0].file_status, FileStatus::Missing);
    }

    #[test]
    fn test_integration_with_real_data() {
        let test_path = r"F:\test-cli\patch_DESKTOP-7T8SD61_20260625_1417";
        if !std::path::Path::new(test_path).exists() {
            eprintln!("SKIP: real test data not found");
            return;
        }
        let report = load_report(std::path::Path::new(test_path)).unwrap();
        let results = run_all_checks(&report, std::path::Path::new(test_path));

        // Menu checks: tab grouping should pass
        assert!(results.menu.tab_grouping.passed);

        // Label: some sources in real data have empty labels
        if !results.menu.label_non_empty.passed {
            eprintln!("  (expected: real data has empty-label sources)");
        }

        assert!(results.menu.default_selection.passed);
        assert!(results.menu.menu_order.passed);
        assert_eq!(results.total_sources, report.sources.len());
    }

    /// 跨语言同步检查：直接读前端渲染器元数据的唯一事实源 `renderers.json`，
    /// 而非抄一遍字面量。前端新增/移除渲染器若不同步更新本 const，此测试即红。
    ///
    /// 2026-09-18 订正：元数据早已从 `renderers/index.tsx` 的字面量迁到 `renderers.json`，
    /// 旧版刮 `index.tsx` 的 `render: "` 字面量从此命中空集（left=[10] vs right=[]），
    /// 该门禁长期红灯。形态与处置见 `docs/architecture-review-2026-09-18.md`。
    #[test]
    fn test_known_renderers_in_sync_with_gui() {
        let json_path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../apps/gui/src/renderers/renderers.json"
        );
        let source = std::fs::read_to_string(json_path)
            .unwrap_or_else(|e| panic!("读取前端渲染器注册表 {} 失败: {e}", json_path));

        // 解析成元数据数组后取 render 值：比刮源文本更抗排版变化（注释/换行/字段顺序）。
        let metas: Vec<serde_json::Value> =
            serde_json::from_str(&source).unwrap_or_else(|e| panic!("解析 {} 失败: {e}", json_path));
        let mut ts: Vec<&str> = metas
            .iter()
            .map(|m| {
                m.get("render")
                    .and_then(|v| v.as_str())
                    .unwrap_or_else(|| panic!("{} 中有一条元数据缺少 render 字段: {m}", json_path))
            })
            .collect();
        ts.sort_unstable();
        ts.dedup();

        let mut rust: Vec<&str> = KNOWN_RENDERERS.to_vec();
        rust.sort_unstable();
        rust.dedup();

        assert_eq!(
            rust, ts,
            "check.rs KNOWN_RENDERERS 与 apps/gui/src/renderers/renderers.json 不同步"
        );
    }

    // ── EPI v2 字段解析（B1 3.2.3）──

    /// v2 形态夹具（`tests/fixtures/report/v2-epi/`）：schema_version/target/encoding/log-folder
    /// 四类 v2 新增量必须被**第二语言门禁**如实解析——解析不了就是跨语言漂移（CLI 产出 v2、
    /// GUI 只认 v1 会静默丢字段）。同时该夹具被 `test_report_fields_are_allowlisted` 递归扫到，
    /// 白名单未同步时同一处会红。
    #[test]
    fn test_v2_fixture_parses() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures/report/v2-epi");
        let report = load_report(&dir).expect("v2 夹具应可解析");
        assert_eq!(report.schema_version, Some(2));
        assert_eq!(
            report
                .target
                .as_ref()
                .and_then(|t| t.get("os"))
                .and_then(|v| v.as_str()),
            Some("windows")
        );
        assert_eq!(report.sources.len(), 2);
        // encoding 声明（GBK 日志）如实抵达消费端
        assert_eq!(report.sources[0].encoding.as_deref(), Some("gbk"));
        // log-folder 是注册表内的第三个 folder 单元：成员清单照常解析
        assert_eq!(report.sources[1].render, "log-folder");
        assert_eq!(
            report.sources[1].files.as_ref().map(|f| f.len()),
            Some(2)
        );
    }

    /// v1 形态（无 schema_version / target / encoding）必须继续解析——宽容档是协议的硬承诺。
    #[test]
    fn test_v1_fixture_still_parses() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures/report/minimal-report");
        let report = load_report(&dir).expect("v1 夹具应可解析（宽容档）");
        assert_eq!(report.schema_version, None);
        assert!(report.target.is_none());
        assert!(report.sources[0].encoding.is_none());
    }

    // ── B3 G5：process-view 转正（planned → stable）──

    /// 夹具 `tests/fixtures/report/process-evidence/`：folder 型 process-view 源
    /// （成员 = processes.csv + proc_detail/<pid>.json）。
    /// 第二语言门禁必须能解析——CLI 侧产出端已把 process-view 升为 stable，
    /// 消费端（本仓）不同步就是跨语言漂移。
    #[test]
    fn test_process_view_fixture_parses_and_is_known() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures/report/process-evidence");
        let report = load_report(&dir).expect("process-evidence 夹具应可解析");
        let src = report
            .sources
            .iter()
            .find(|s| s.render == "process-view")
            .expect("夹具应含 process-view 源");
        // render 词表（与 apps/gui/src/renderers/renderers.json 同步的门禁）
        assert!(
            KNOWN_RENDERERS.contains(&src.render.as_str()),
            "process-view 应已入 KNOWN_RENDERERS（转正）"
        );
        // folder 型：成员清单照常解析
        let files = src.files.as_ref().expect("process-view 应带 files 成员清单");
        assert_eq!(files.len(), 3);
        assert_eq!(
            files.iter().filter(|f| f.path.contains("proc_detail/")).count(),
            2,
            "应有两个详情成员"
        );
        // 菜单门禁：同 module 连续（process-list 两行相邻）
        let menu = check_menu_order(&report);
        assert!(menu.passed, "菜单顺序: {}", menu.detail);
    }

    // ── C5 字段白名单门禁 ──

    #[test]
    fn test_report_fields_are_allowlisted() {
        // C5（docs/constraints.md）：manifest 只含必要字段，禁止 presentation / pipeline /
        // transform 等扩展字段。serde 默认**静默丢弃**未知字段——load_report 的类型化解析
        // 根本看不见它们，所以门禁必须查原始 JSON 的键。
        // 白名单口径 = `domain/report.rs` 的 Report / ReportSource 实字段（2026-09-18 实测
        // 10 源字段 + 7 报告字段；2026-10-12 B1 随 EPI v2 增补 1 源字段 + 2 报告字段）。
        // 新增合法字段必须显式进白名单（评审可见），禁令双向生效。
        const REPORT_KEYS: &[&str] = &[
            "renderer_version", // winir-toolbox evidence package version
            "config_name",
            "time",
            "total_seconds",
            "error",
            "summary",
            "sources",
            "variables",
            // EPI v2 §4.1
            "schema_version",
            "target",
        ];
        const SOURCE_KEYS: &[&str] = &[
            "path",
            "module",
            "label",
            "render",
            "group",
            "files",
            "badge",
            "duration",
            "summary",
            "error",
            // EPI v2 §4.2
            "encoding",
        ];

        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures/report");

        fn collect_report_json(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).expect("read_dir fixtures/report 失败") {
                let path = entry.expect("read_dir entry 失败").path();
                if path.is_dir() {
                    collect_report_json(&path, out);
                } else if path.file_name().is_some_and(|name| name == "report.json") {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        collect_report_json(&fixtures, &mut files);
        assert!(
            !files.is_empty(),
            "tests/fixtures/report 下扫不到任何 report.json——门禁失去监督对象"
        );

        let mut violations = Vec::new();
        for file in &files {
            let raw: serde_json::Value = serde_json::from_str(
                &std::fs::read_to_string(file).expect("读取 report.json 夹具失败"),
            )
            .unwrap_or_else(|e| panic!("{} 不是合法 JSON: {e}", file.display()));

            let Some(obj) = raw.as_object() else {
                violations.push(format!("{}: 顶层不是 JSON 对象", file.display()));
                continue;
            };
            for key in obj.keys() {
                if !REPORT_KEYS.contains(&key.as_str()) {
                    violations.push(format!(
                        "{}: Report 层多余字段 `{}`（C5 禁令；若为合法新字段请更新 REPORT_KEYS 白名单并说明）",
                        file.display(),
                        key
                    ));
                }
            }
            if let Some(sources) = obj.get("sources").and_then(|v| v.as_array()) {
                for (index, source) in sources.iter().enumerate() {
                    let Some(sobj) = source.as_object() else {
                        violations.push(format!(
                            "{}: sources[{index}] 不是 JSON 对象",
                            file.display()
                        ));
                        continue;
                    };
                    for key in sobj.keys() {
                        if !SOURCE_KEYS.contains(&key.as_str()) {
                            violations.push(format!(
                                "{}: sources[{index}] 多余字段 `{}`（C5 禁令；若为合法新字段请更新 SOURCE_KEYS 白名单并说明）",
                                file.display(),
                                key
                            ));
                        }
                    }
                }
            }
        }

        assert!(
            violations.is_empty(),
            "C5 字段白名单违规 {} 处:\n{}",
            violations.len(),
            violations.join("\n")
        );
    }
}
