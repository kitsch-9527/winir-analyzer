pub mod table_types;
pub mod parsers;
pub mod process_evidence;
pub mod reg;
pub mod report;
pub mod sqlite_value;
pub mod text;

/// 排序方向（共享类型，CSV 等多处使用）
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SortDir {
    Asc,
    Desc,
}
