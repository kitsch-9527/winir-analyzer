//! Type definitions for the HotEC operator system.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// ── Input types ──

/// Input for Operator.load()
#[derive(Debug, Clone)]
pub struct OperatorInput {
    /// Absolute path to the file
    pub path: String,
    /// Report root directory (for resolving relative paths)
    pub report_root: String,
    /// 文本族字节编码提示（EPI v2 §4.2：`utf-8` / `utf-16le` / `utf-16be` / `gbk` / `binary`）。
    ///
    /// 采集端在 `report.json` 的 `source.encoding` 里**如实声明**；消费端
    /// **MUST 尊重 MUST NOT 猜测**（GBK 日志 / UTF-16 reg 是现场常态）。
    /// `None` = 该源未声明 → 由算子自己的探测/缺省策略决定（现状行为，向后兼容）。
    pub encoding_override: Option<String>,
}

// ── Output types ──

/// Result of Operator.load()
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadResult {
    /// Path to the SQLite database file
    pub db_path: String,
    /// Total number of records
    pub total_records: usize,
    /// Suggested renderer type
    pub render: String,
    /// Session identifier for subsequent queries
    pub session_id: String,
    /// Normalized event database path (Sigma 预留)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normalized_db_path: Option<String>,
}

/// Query parameters for Operator.query()
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryParams {
    /// Offset for pagination (0-based)
    #[serde(default)]
    pub offset: usize,
    /// Limit for pagination
    #[serde(default = "default_limit")]
    pub limit: usize,
    /// Sort specification
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<SortSpec>,
    /// Filter specification
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter: Option<FilterSpec>,
    /// Search query
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
}

fn default_limit() -> usize {
    100
}

/// Sort specification
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SortSpec {
    pub field: String,
    pub order: SortOrder,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortOrder {
    Asc,
    Desc,
}

/// Filter specification
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterSpec {
    pub field: String,
    pub op: FilterOp,
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FilterOp {
    Eq,
    Ne,
    Gt,
    Lt,
    Gte,
    Lte,
    Contains,
    StartsWith,
    EndsWith,
    In,
}

/// Result of Operator.query()
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResult {
    /// Column definitions
    pub columns: Vec<ColumnDef>,
    /// Row data (each row is a list of values)
    pub rows: Vec<Vec<serde_json::Value>>,
    /// Total number of records (for pagination)
    pub total: usize,
    /// Current offset
    pub offset: usize,
    /// Current limit
    pub limit: usize,
}

/// Column definition
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnDef {
    /// Column name
    pub name: String,
    /// Column type
    pub col_type: ColumnType,
    /// Display label (optional, defaults to name)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Column type
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnType {
    String,
    Number,
    Integer,
    Boolean,
    DateTime,
}

// ── Progress types ──

/// Progress event during file loading
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgressEvent {
    /// Phase of the operation
    pub phase: ProgressPhase,
    /// Progress percentage (0-100)
    pub percent: f64,
    /// Optional message
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Phase of the operation
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProgressPhase {
    Loading,
    Parsing,
    Importing,
    Indexing,
    Done,
}

// ── Extended query types (optional, for text-like operators) ──

/// Tree navigation action for hierarchical data sources (registry, folder trees).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum TreeAction {
    /// Direct children of a parent path
    Children { parent_path: String },
    /// Values of a node
    Values { node_path: String },
    /// Resolve a full path to its node (empty path = root preview)
    Resolve { node_path: String },
    /// Full-text search across keys/values
    Search { query: String },
}

/// Result payload for tree_query. Shape depends on TreeAction:
/// Children/Resolve → node object (name/full_path/has_children/children/values);
/// Values → array of value objects; Search → array of path strings.
pub type TreeQueryResult = serde_json::Value;

/// Search options for Operator.search()
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchOptions {
    /// Case-sensitive search
    #[serde(default)]
    pub case_sensitive: bool,
    /// Encoding override (e.g., "utf-8", "gbk")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding_override: Option<String>,
}

/// Search result from Operator.search()
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    /// Individual matches
    pub matches: Vec<SearchMatch>,
    /// Total number of matches
    pub total_matches: u64,
}

/// A single search match
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchMatch {
    /// 0-based line number
    pub line: u64,
    /// Column start (byte offset within line)
    pub col_start: u32,
    /// Column end (byte offset within line)
    pub col_end: u32,
}

// ── Sigma 预留类型（阶段 3）──

/// Field definition for Sigma rule consumption
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FieldDef {
    pub name: String,
    pub field_type: String,
    pub description: Option<String>,
}

/// Sigma rule (simplified)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SigmaRule {
    pub id: String,
    pub title: String,
    pub level: String,
    pub detection: serde_json::Value,
}

/// Normalized event for Sigma Correlation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedEvent {
    pub timestamp: String,
    pub source: String,
    pub entity_type: String,
    pub entity_id: String,
    pub event_type: String,
    pub fields: HashMap<String, serde_json::Value>,
    pub raw_event: Option<String>,
}
