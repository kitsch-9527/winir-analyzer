use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

// ── Data Models ──

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, TS)]
#[ts(export)]
pub struct Report {
    pub config_name: String,
    pub time: String,
    pub total_seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub summary: ReportSummary,
    pub sources: Vec<ReportSource>,
    #[ts(type = "Record<string, unknown>")]
    pub variables: HashMap<String, serde_json::Value>,
    /// EPI v2（§4.1）：协议版本。缺省视为 1（v1 形态容忍）。消费端按它决定宽容档口径。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
    /// EPI v2（§4.1）：采集目标环境元数据（provenance 性质，**不参与路由**）。
    /// 用 serde_json::Value 而非强类型：协议规定 `additionalProperties: true`，形状自演进。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "Record<string, unknown> | null")]
    pub target: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, TS)]
#[ts(export)]
pub struct ReportSummary {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
}

/// 文件夹源（`render="copy-view"`/`"folder-view"`）的成员文件清单项。
#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, TS)]
#[ts(export)]
pub struct FileMeta {
    /// 成员文件相对报告根的路径（正斜杠）。
    pub path: String,
    /// 成员文件大小（字节）。Ts 映射为 number（Tauri invoke 经 JSON 交付的是 JS number）。
    #[ts(type = "number")]
    pub size: u64,
    /// 成员渲染器（按成员路径后缀派生；老报告缺失 → None，前端按扩展名兜底，默认 text-view）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub render: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, TS)]
#[ts(export)]
pub struct ReportSource {
    pub path: String,
    pub module: String,
    pub label: String,
    pub render: String,
    /// 层级分组路径（`/` 分隔，相对报告根）。由采集端声明；缺失时 GUI 从 `path` 目录兑底推导。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// 文件夹源（`render="copy-view"`/`"folder-view"`/`"log-folder"`）的成员清单；普通文件源为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<FileMeta>>,
    /// EPI v2（§4.2）：文本族字节编码提示 `utf-8`/`utf-16le`/`utf-16be`/`gbk`/`binary`。
    /// 采集端如实声明，消费端 **MUST 尊重 MUST NOT 猜测**（GBK 日志/UTF-16 reg 是真实常态）；
    /// 缺失 → 按 utf-8 处理（v1 形态容忍）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    pub badge: i32,
    pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
