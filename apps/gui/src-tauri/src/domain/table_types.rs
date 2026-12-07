//! 表格数据共享类型。
//!
//! CSV 解析器和 JSON 展平器都产出此结构，前端 AG Grid 统一消费。

use ts_rs::TS;

// ── Column type ──

/// 列类型（由解析器自动推断）
#[derive(Debug, Clone, PartialEq, serde::Serialize, TS)]
#[ts(export)]
pub enum ColumnType {
    String,
    Number,
    Integer,
}

// ── Cell value ──

/// 单元格值
///
/// `#[serde(untagged)]` 使得序列化为裸值而非包裹对象：
/// - `String("hello")` → `"hello"`
/// - `Integer(42)` → `42`
/// - `Number(3.14)` → `3.14`
/// - `Null` → `null`
///
/// 这样前端可以直接消费，无需额外转换。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[serde(untagged)]
#[ts(untagged)]
pub enum CellValue {
    String(String),
    Number(f64),
    Integer(i64),
    Null,
}

// ── Column definition ──

/// 列定义
#[derive(Debug, Clone, PartialEq, serde::Serialize, TS)]
#[ts(export)]
pub struct ColumnDef {
    pub name: String,
    pub col_type: ColumnType,
}

// ── Table result ──

/// 解析/展平后的表格数据
#[derive(Debug, Clone, PartialEq, serde::Serialize, TS)]
#[ts(export)]
pub struct TableData {
    pub headers: Vec<ColumnDef>,
    pub rows: Vec<Vec<CellValue>>,
    /// 每列的唯一值计数，前端多选筛选用
    /// 由解析器在解析时同步计算，避免前端二次扫描
    pub column_value_counts: Vec<Vec<(String, u64)>>,
}
