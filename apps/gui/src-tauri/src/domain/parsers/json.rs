//! JSON 展平模块。
//!
//! 将 JSON 数据展平为表格格式（行+列），供 AG Grid 消费。
//!
//! # 行为
//! - JSON 数组 → 每个元素为一行
//! - JSON 对象 → 单行
//! - 嵌套对象 → 按点号展平（`{"a": {"b": 1}}` → 列 `"a.b"`）
//! - 数组值 → 序列化为字符串
//! - 顶层键名作为表头

use crate::domain::table_types::{CellValue, ColumnDef, ColumnType, TableData};

// ── Types ──

#[derive(Debug)]
pub struct FlattenError {
    pub message: String,
}

// ── Public API ──

/// 展平 JSON 字节数据为表格。
pub fn flatten_json(bytes: &[u8]) -> Result<TableData, FlattenError> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| FlattenError {
            message: format!("JSON 解析失败: {}", e),
        })?;

    match value {
        serde_json::Value::Array(arr) => flatten_array(arr),
        serde_json::Value::Object(_) => flatten_object(value),
        _ => Err(FlattenError {
            message: "JSON 必须是对象或数组".into(),
        }),
    }
}

// ── Internal ──

/// 展平对象为单行表格
fn flatten_object(value: serde_json::Value) -> Result<TableData, FlattenError> {
    if let serde_json::Value::Object(map) = &value {
        let mut fields: Vec<(String, serde_json::Value)> = Vec::new();
        collect_fields(map, "", &mut fields);

        let headers: Vec<ColumnDef> = fields
            .iter()
            .map(|(name, val)| ColumnDef {
                name: name.clone(),
                col_type: json_type_to_col_type(val),
            })
            .collect();

        let row: Vec<CellValue> = fields
            .into_iter()
            .map(|(_, val)| json_to_cell_value(val))
            .collect();

        return Ok(TableData {
            headers,
            rows: vec![row],
            column_value_counts: vec![],
        });
    }
    unreachable!()
}

/// 展平数组每个元素为行
fn flatten_array(arr: Vec<serde_json::Value>) -> Result<TableData, FlattenError> {
    if arr.is_empty() {
        return Ok(TableData {
            headers: vec![],
            rows: vec![],
            column_value_counts: vec![],
        });
    }

    // 统一所有元素中的字段名
    let mut all_keys: Vec<String> = Vec::new();
    for item in &arr {
        if let serde_json::Value::Object(map) = item {
            let mut fields: Vec<(String, serde_json::Value)> = Vec::new();
            collect_fields(map, "", &mut fields);
            for (key, _) in &fields {
                if !all_keys.contains(key) {
                    all_keys.push(key.clone());
                }
            }
        }
    }

    // 构建行
    let mut rows: Vec<Vec<CellValue>> = Vec::new();
    for item in &arr {
        let mut row_values: Vec<CellValue> = Vec::new();
        if let serde_json::Value::Object(map) = item {
            let mut fields: std::collections::BTreeMap<String, CellValue> =
                std::collections::BTreeMap::new();
            let mut raw: Vec<(String, serde_json::Value)> = Vec::new();
            collect_fields(map, "", &mut raw);
            for (key, val) in raw {
                fields.insert(key.clone(), json_to_cell_value(val));
            }
            for key in &all_keys {
                row_values.push(fields.remove(key.as_str()).unwrap_or(CellValue::Null));
            }
        } else {
            // 非对象元素，容错
            row_values.push(json_to_cell_value(item.clone()));
        }
        rows.push(row_values);
    }

    // 推断列类型（遍历每列采样）
    let headers: Vec<ColumnDef> = all_keys
        .into_iter()
        .enumerate()
        .map(|(ci, name)| {
            let typ = infer_col_type(ci, &rows);
            ColumnDef { name, col_type: typ }
        })
        .collect();

    Ok(TableData { headers, rows, column_value_counts: vec![] })
}

/// 递归收集字段（点号展平）
fn collect_fields(
    map: &serde_json::Map<String, serde_json::Value>,
    prefix: &str,
    out: &mut Vec<(String, serde_json::Value)>,
) {
    for (key, val) in map {
        let full_key = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{}.{}", prefix, key)
        };
        match val {
            serde_json::Value::Object(inner) => collect_fields(inner, &full_key, out),
            _ => out.push((full_key, val.clone())),
        }
    }
}

/// JSON 值 → CellValue
fn json_to_cell_value(val: serde_json::Value) -> CellValue {
    match val {
        serde_json::Value::Null => CellValue::Null,
        serde_json::Value::Bool(b) => CellValue::String(b.to_string()),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                CellValue::Integer(i)
            } else {
                CellValue::Number(n.as_f64().unwrap_or(0.0))
            }
        }
        serde_json::Value::String(s) => CellValue::String(s),
        // 数组和对象 → 序列化为字符串
        other => CellValue::String(other.to_string()),
    }
}

/// JSON 值 → 列类型（仅用于对象单行）
fn json_type_to_col_type(val: &serde_json::Value) -> ColumnType {
    match val {
        serde_json::Value::Number(n) => {
            if n.is_f64() {
                ColumnType::Number
            } else {
                ColumnType::Integer
            }
        }
        serde_json::Value::String(_) => ColumnType::String,
        serde_json::Value::Bool(_) => ColumnType::String,
        serde_json::Value::Null => ColumnType::String,
        serde_json::Value::Array(_) => ColumnType::String,
        serde_json::Value::Object(_) => ColumnType::String,
    }
}

/// 从所有行中推断列类型（查指定列索引）
fn infer_col_type(col_index: usize, rows: &[Vec<CellValue>]) -> ColumnType {
    let mut all_integer = true;
    let mut all_number = true;
    let mut has_non_null = false;
    let n = rows.len().min(100); // 采样前 100 行

    for row in rows.iter().take(n) {
        if let Some(cell) = row.get(col_index) {
            match cell {
                CellValue::Integer(_) => {
                    has_non_null = true;
                }
                CellValue::Number(_) => {
                    has_non_null = true;
                    all_integer = false;
                }
                CellValue::String(s) => {
                    has_non_null = true;
                    let s = s.as_str();
                    if s.parse::<i64>().is_err() {
                        all_integer = false;
                    }
                    if s.parse::<f64>().is_err() {
                        all_number = false;
                    }
                }
                CellValue::Null => {}
            }
        }
    }

    if !has_non_null {
        return ColumnType::String;
    }
    if all_integer {
        ColumnType::Integer
    } else if all_number {
        ColumnType::Number
    } else {
        ColumnType::String
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flatten_array_of_objects() {
        let json = br#"[
            {"name": "alice", "age": 30, "score": 95.5},
            {"name": "bob", "age": 25, "score": 88.0}
        ]"#;
        let result = flatten_json(json).unwrap();
        assert_eq!(result.headers.len(), 3);
        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.rows[0][0], CellValue::String("alice".into()));
        assert_eq!(result.rows[0][1], CellValue::Integer(30));
        assert_eq!(result.rows[0][2], CellValue::Number(95.5));
    }

    #[test]
    fn flatten_single_object() {
        let json = br#"{"os": "Windows", "version": "10.0", "build": 26100}"#;
        let result = flatten_json(json).unwrap();
        assert_eq!(result.headers.len(), 3);
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0][0], CellValue::String("Windows".into()));
        assert_eq!(result.rows[0][2], CellValue::Integer(26100));
    }

    #[test]
    fn flatten_nested_object_with_dot_notation() {
        let json = br#"{"system": {"os": "Windows", "arch": "x64"}, "user": {"name": "admin"}}"#;
        let result = flatten_json(json).unwrap();
        assert_eq!(result.headers.len(), 3);
        let names: Vec<&str> = result.headers.iter().map(|h| h.name.as_str()).collect();
        assert!(names.contains(&"system.os"));
        assert!(names.contains(&"system.arch"));
        assert!(names.contains(&"user.name"));
    }

    #[test]
    fn empty_array_returns_empty_table() {
        let json = b"[]";
        let result = flatten_json(json).unwrap();
        assert_eq!(result.headers.len(), 0);
        assert_eq!(result.rows.len(), 0);
    }

    #[test]
    fn invalid_json_returns_error() {
        let json = b"not json";
        let result = flatten_json(json);
        assert!(result.is_err());
        assert!(result.unwrap_err().message.contains("JSON 解析失败"));
    }

    #[test]
    fn primitive_json_returns_error() {
        let json = b"\"just a string\"";
        let result = flatten_json(json);
        assert!(result.is_err());
    }

    #[test]
    fn array_with_mixed_fields_merges_all_keys() {
        let json = br#"[
            {"a": 1, "b": 2},
            {"a": 3, "c": 4}
        ]"#;
        let result = flatten_json(json).unwrap();
        let names: Vec<&str> = result.headers.iter().map(|h| h.name.as_str()).collect();
        assert!(names.contains(&"a"));
        assert!(names.contains(&"b"));
        assert!(names.contains(&"c"));
        assert_eq!(result.rows.len(), 2);
        // Row 0 has a, b; c is null
        assert_eq!(result.rows[0][names.iter().position(|&n| n == "a").unwrap()], CellValue::Integer(1));
        assert_eq!(result.rows[0][names.iter().position(|&n| n == "b").unwrap()], CellValue::Integer(2));
        // Row 1 has a, c; b is null
        assert_eq!(result.rows[1][names.iter().position(|&n| n == "a").unwrap()], CellValue::Integer(3));
    }
}
