use serde::Deserialize;
use std::collections::HashMap;
use std::path::Path;

// ── Data Models ──

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct Report {
    pub config_name: String,
    pub time: String,
    pub total_seconds: f64,
    pub error: Option<String>,
    pub summary: ReportSummary,
    pub sources: Vec<ReportSource>,
    pub variables: HashMap<String, serde_json::Value>,
    /// EPI v2 §4.1：协议版本（缺省 = v1）。tolerant：老包无此键。
    #[serde(default)]
    pub schema_version: Option<u32>,
    /// EPI v2 §4.1：采集目标元数据（不参与路由）。tolerant：老包无此键。
    #[serde(default)]
    pub target: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct ReportSummary {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct FileMeta {
    pub path: String,
    pub size: u64,
    #[serde(default)]
    pub render: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct ReportSource {
    pub path: String,
    pub module: String,
    pub label: String,
    pub render: String,
    /// 层级分组路径（`/` 分隔，相对报告根）。
    #[serde(default)]
    pub group: Option<String>,
    /// 文件夹源（`render="copy-view"`/`"folder-view"`/`"log-folder"`）的成员清单；普通文件源为 `None`。
    #[serde(default)]
    pub files: Option<Vec<FileMeta>>,
    /// EPI v2 §4.2：文本族编码提示（消费端 MUST 尊重 MUST NOT 猜测）。tolerant：老包无此键。
    #[serde(default)]
    pub encoding: Option<String>,
    pub badge: i32,
    pub duration: f64,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

/// Load report.json from the given directory.
pub fn load_report(dir: &Path) -> Result<Report, String> {
    let report_path = dir.join("report.json");
    let content =
        std::fs::read_to_string(&report_path).map_err(|e| format!("无法读取 report.json: {}", e))?;
    serde_json::from_str::<Report>(&content)
        .map_err(|e| format!("解析 report.json 失败: {}", e))
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_json() -> &'static str {
        r#"{
            "config_name": "patch-v3",
            "time": "2026-06-25T14:17:39+08:00",
            "total_seconds": 19.58,
            "summary": { "total": 3, "passed": 2, "failed": 1, "skipped": 0 },
            "sources": [
                {
                    "path": "EventLogs/setup.evtx",
                    "module": "event-log",
                    "label": "Setup",
                    "render": "evtx-view",
                    "badge": 0,
                    "duration": 0.02,
                    "summary": "exported Setup"
                },
                {
                    "path": "qfe.json",
                    "module": "qfe",
                    "label": "QFE",
                    "render": "json-table",
                    "badge": 1,
                    "duration": 1.29,
                    "error": "partial failure"
                }
            ],
            "variables": { "SystemRoot": "C:\\Windows" }
        }"#
    }

    #[test]
    fn test_load_report_success() {
        let dir = std::env::temp_dir()
            .join(format!("rv_test_load_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("report.json"), sample_json()).unwrap();

        let report = load_report(&dir).unwrap();
        assert_eq!(report.config_name, "patch-v3");
        assert_eq!(report.sources.len(), 2);
        assert_eq!(report.sources[0].module, "event-log");
        assert_eq!(report.sources[1].badge, 1);
        assert_eq!(report.sources[1].error.as_deref(), Some("partial failure"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_report_missing_file() {
        let result = load_report(Path::new("Z:\\nonexistent_path_xyzzy"));
        assert!(result.is_err());
    }

    #[test]
    fn test_load_report_invalid_json() {
        let dir = std::env::temp_dir()
            .join(format!("rv_test_invalid_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("report.json"), "not json").unwrap();

        let result = load_report(&dir);
        assert!(result.is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
