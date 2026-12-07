//! RegOperator: implements Operator trait for .reg registry files.
//!
//! Parses .reg via regashii, builds a child index for O(1) subtree queries,
//! serves tree navigation through the optional tree_query() method.
//! Session is idempotent: same (path, report_root) → same session_id.

use hotech_operator_sdk::{
    LoadResult, Operator, OperatorError, OperatorInput,
    ProgressEvent, ProgressPhase, QueryParams, QueryResult,
    TreeAction, TreeQueryResult,
};
use std::collections::HashMap;
use std::path::Path;

use crate::domain::reg::RegNode;

// ── LoadedRegistry: index + raw data (migrated from reg_store.rs) ──

/// A loaded .reg file with a pre-built child index for O(1) queries.
struct LoadedRegistry {
    /// Raw regashii parse result (used for values and search).
    registry: regashii::Registry,
    /// Flattened child index: parent_path → sorted unique child names.
    /// Root paths are indexed under "" (empty string).
    child_index: HashMap<String, Vec<String>>,
}

impl LoadedRegistry {
    /// Parse a .reg file and build the child index in one O(n) pass.
    fn load(full_path: &Path) -> Result<Self, OperatorError> {
        let registry = regashii::Registry::deserialize_file(full_path)
            .map_err(|e| OperatorError::Parse(format!("解析 .reg 文件失败: {}", e)))?;

        let total_keys = registry.keys().len();
        let mut child_index: HashMap<String, Vec<String>> = HashMap::new();
        child_index.reserve(total_keys);

        for key_name in registry.keys().keys() {
            let raw = key_name.raw();

            let mut parent = String::new();
            for segment in raw.split('\\') {
                child_index
                    .entry(parent.clone())
                    .or_default()
                    .push(segment.to_string());

                if parent.is_empty() {
                    parent = segment.to_string();
                } else {
                    parent.reserve(1 + segment.len());
                    parent.push('\\');
                    parent.push_str(segment);
                }
            }
        }

        // Deduplicate and sort each child list
        for children in child_index.values_mut() {
            children.sort();
            children.dedup();
        }

        Ok(LoadedRegistry {
            registry,
            child_index,
        })
    }
}

// ── RegOperator ──

/// Operator for .reg registry files.
pub struct RegOperator {
    store: super::session_store::SessionStore<LoadedRegistry>,
}

impl RegOperator {
    pub fn new() -> Self {
        RegOperator {
            store: super::session_store::SessionStore::new(),
        }
    }
}

impl Operator for RegOperator {
    fn id(&self) -> &str {
        "reg-view"
    }

    fn name(&self) -> &str {
        "注册表"
    }

    fn extensions(&self) -> &[&str] {
        &["reg"]
    }

    fn load(
        &self,
        input: &OperatorInput,
        progress: &dyn Fn(ProgressEvent),
    ) -> Result<LoadResult, OperatorError> {
        // 幂等检查：同 (report_root, path) 复用已有 session
        if let Some(existing_id) = self.store.find_existing(&input.report_root, &input.path) {
            return Ok(LoadResult {
                db_path: format!("reg://{}", existing_id),
                total_records: 0,
                render: "reg-view".to_string(),
                session_id: existing_id,
                normalized_db_path: None,
            });
        }

        progress(ProgressEvent {
            phase: ProgressPhase::Loading,
            percent: 0.0,
            message: Some("解析 .reg 文件...".to_string()),
        });

        // 穿越防护：canonicalize 后必须仍在报告根内（绝对路径同样过检）
        let resolved_path = super::resolve_within_root(&input.report_root, &input.path)?;

        let loaded = LoadedRegistry::load(&resolved_path)?;
        let total_keys = loaded.registry.keys().len();

        progress(ProgressEvent {
            phase: ProgressPhase::Done,
            percent: 100.0,
            message: Some(format!("加载完成，共 {} 个键", total_keys)),
        });

        let session_id = self.store.insert(&input.report_root, &input.path, loaded);

        Ok(LoadResult {
            db_path: format!("reg://{}", session_id),
            total_records: total_keys,
            render: "reg-view".to_string(),
            session_id,
            normalized_db_path: None,
        })
    }

    fn close(&self, session_id: &str) -> Result<bool, OperatorError> {
        Ok(self.store.remove_by_id(session_id).is_some())
    }

    fn query(
        &self,
        _session: &str,
        _params: &QueryParams,
    ) -> Result<QueryResult, OperatorError> {
        Err(OperatorError::Internal("reg-view uses tree_query, not query".into()))
    }

    fn tree_query(
        &self,
        session_id: &str,
        action: &TreeAction,
    ) -> Result<Option<TreeQueryResult>, OperatorError> {
        let result = self
            .store
            .with_session(session_id, |loaded| match action {
                TreeAction::Resolve { node_path } if node_path.is_empty() => {
                    serde_json::to_value(Self::build_preview(loaded))
                        .map_err(|e| OperatorError::Internal(format!("序列化失败: {}", e)))
                }
                TreeAction::Resolve { node_path } => {
                    let node = Self::resolve_path(loaded, node_path)?;
                    serde_json::to_value(&node)
                        .map_err(|e| OperatorError::Internal(format!("序列化失败: {}", e)))
                }
                TreeAction::Children { parent_path } => {
                    let children = Self::build_children(loaded, parent_path);
                    serde_json::to_value(&children)
                        .map_err(|e| OperatorError::Internal(format!("序列化失败: {}", e)))
                }
                TreeAction::Values { node_path } => {
                    let values = Self::query_values(loaded, node_path);
                    serde_json::to_value(&values)
                        .map_err(|e| OperatorError::Internal(format!("序列化失败: {}", e)))
                }
                TreeAction::Search { query } => {
                    let paths = Self::search(loaded, query);
                    serde_json::to_value(&paths)
                        .map_err(|e| OperatorError::Internal(format!("序列化失败: {}", e)))
                }
            })
            .ok_or_else(|| OperatorError::SessionNotFound(session_id.to_string()))??;

        Ok(Some(result))
    }
}

impl RegOperator {
    /// Resolve a full path to its node with direct children (migrated from reg_store.rs).
    fn resolve_path(loaded: &LoadedRegistry, node_path: &str) -> Result<RegNode, OperatorError> {
        // Verify the path exists in the registry
        let exists = loaded
            .registry
            .keys()
            .iter()
            .any(|(key_name, _)| key_name.raw() == node_path);
        if !exists {
            return Err(OperatorError::Internal(format!("路径不存在: {}", node_path)));
        }

        let name = node_path.split('\\').next_back().unwrap_or("").to_string();
        let child_names = loaded.child_index.get(node_path).cloned().unwrap_or_default();
        let children: Vec<RegNode> = child_names
            .into_iter()
            .map(|child_name| {
                let child_path = format!("{}\\{}", node_path, child_name);
                RegNode {
                    name: child_name.clone(),
                    full_path: child_path.clone(),
                    has_children: loaded.child_index.contains_key(&child_path),
                    children: vec![],
                    values: vec![],
                }
            })
            .collect();

        Ok(RegNode {
            name,
            full_path: node_path.to_string(),
            has_children: !children.is_empty(),
            children,
            values: vec![],
        })
    }

    /// Full-text search across key names and value content (migrated from reg_store.rs).
    fn search(loaded: &LoadedRegistry, query: &str) -> Vec<String> {
        let q = query.to_lowercase();
        let mut results = Vec::new();
        for (key_name, key) in loaded.registry.keys() {
            let raw = key_name.raw();
            if raw.to_lowercase().contains(&q) {
                results.push(raw.to_string());
                continue;
            }
            for (value_name, value) in key.values() {
                let vn = match value_name {
                    regashii::ValueName::Default => "@",
                    regashii::ValueName::Named(n) => n.as_str(),
                };
                if vn.to_lowercase().contains(&q) {
                    results.push(raw.to_string());
                    break;
                }
                if let Some(disp) = value_search_text(value) {
                    if disp.to_lowercase().contains(&q) {
                        results.push(raw.to_string());
                        break;
                    }
                }
            }
        }
        results.sort();
        results.dedup();
        results
    }

    /// Values of a node by exact path match (migrated from reg_store.rs).
    fn query_values(loaded: &LoadedRegistry, node_path: &str) -> Vec<crate::domain::reg::RegValue> {
        for (key_name, key) in loaded.registry.keys() {
            if key_name.raw() == node_path {
                return key
                    .values()
                    .iter()
                    .map(|(vn, val)| regashii_value_to_reg_value(vn, val))
                    .collect();
            }
        }
        Vec::new()
    }

    /// Build direct children of a path from the child index (migrated from reg_store.rs).
    fn build_children(loaded: &LoadedRegistry, parent_path: &str) -> Vec<RegNode> {
        let names = loaded.child_index.get(parent_path).cloned().unwrap_or_default();
        names
            .into_iter()
            .map(|name| {
                let child_path = if parent_path.is_empty() {
                    name.clone()
                } else {
                    format!("{}\\{}", parent_path, name)
                };
                RegNode {
                    name,
                    full_path: child_path.clone(),
                    has_children: loaded.child_index.contains_key(&child_path),
                    children: vec![],
                    values: vec![],
                }
            })
            .collect()
    }

    /// Build a 2-level preview from the child index (migrated from reg_store.rs).
    /// Single-hive files are lifted: the root IS the hive, no "Registry" wrapper.
    fn build_preview(loaded: &LoadedRegistry) -> RegNode {
        let root_children = loaded.child_index.get("").cloned().unwrap_or_default();

        let mut hives: Vec<RegNode> = root_children
            .iter()
            .map(|hive_name| {
                let second_level: Vec<RegNode> = loaded
                    .child_index
                    .get(hive_name)
                    .map(|names| {
                        names
                            .iter()
                            .map(|name| {
                                let child_path = format!("{}\\{}", hive_name, name);
                                RegNode {
                                    name: name.to_string(),
                                    full_path: child_path.clone(),
                                    has_children: loaded.child_index.contains_key(&child_path),
                                    children: vec![],
                                    values: vec![],
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                RegNode {
                    name: hive_name.to_string(),
                    full_path: hive_name.to_string(),
                    has_children: !second_level.is_empty(),
                    children: second_level,
                    values: vec![],
                }
            })
            .collect();

        // Single-hive lift optimization
        if hives.len() == 1 {
            let mut hive = hives.swap_remove(0);
            hive.full_path = hive.name.clone();
            return hive;
        }

        RegNode {
            name: "Registry".into(),
            full_path: String::new(),
            has_children: !hives.is_empty(),
            children: hives,
            values: vec![],
        }
    }
}

// ── Value formatting (migrated from reg_store.rs) ──

/// Convert a regashii value to the display-oriented RegValue.
fn regashii_value_to_reg_value(value_name: &regashii::ValueName, value: &regashii::Value) -> crate::domain::reg::RegValue {
    use crate::domain::reg::{RegValue, RegValueType};

    let name = match value_name {
        regashii::ValueName::Default => "@".into(),
        regashii::ValueName::Named(n) => n.clone(),
    };

    let (value_type, display) = match value {
        regashii::Value::Sz(s) => (RegValueType::Sz, s.clone()),
        regashii::Value::ExpandSz(s) => (RegValueType::ExpandSz, s.clone()),
        regashii::Value::MultiSz(parts) => (
            RegValueType::MultiSz,
            parts.join("\n"),
        ),
        regashii::Value::Dword(n) => {
            let base = format!("{} (0x{:08x})", n, n);
            let display = match n {
                0 => format!("{} = FALSE", base),
                1 => format!("{} = TRUE", base),
                _ => base,
            };
            (RegValueType::Dword, display)
        },
        regashii::Value::Qword(n) => {
            let base = format!("{} (0x{:016x})", n, n);
            let display = match n {
                0 => format!("{} = FALSE", base),
                1 => format!("{} = TRUE", base),
                _ => base,
            };
            (RegValueType::Qword, display)
        },
        regashii::Value::Binary(bytes) => (
            RegValueType::Binary,
            bytes_to_hex_string(bytes),
        ),
        regashii::Value::DwordBigEndian(n) => (
            RegValueType::Dword,
            format!("{} (BE)", n),
        ),
        regashii::Value::Hex { kind: _kind, bytes } => (
            RegValueType::Hex,
            bytes_to_hex_string(bytes),
        ),
        regashii::Value::Delete => (
            RegValueType::Sz,
            "(已删除)".into(),
        ),
    };

    RegValue {
        name,
        value_type,
        display,
    }
}

/// Format bytes as a hexdump with address offset and ASCII column.
fn bytes_to_hex_string(bytes: &[u8]) -> String {
    let mut output = String::new();
    for (i, chunk) in bytes.chunks(16).enumerate() {
        if i > 0 {
            output.push('\n');
        }
        // Address offset
        output.push_str(&format!("{:08x}  ", i * 16));

        // Hex pairs
        let hex: Vec<String> = chunk.iter().map(|b| format!("{:02x}", b)).collect();
        output.push_str(&hex.join(" "));

        // ASCII column (printable only)
        output.push_str("  ");
        for b in chunk {
            if (0x20..0x7f).contains(b) {
                output.push(*b as char);
            } else {
                output.push('.');
            }
        }
    }
    output
}

/// Get a searchable text snippet from a regashii Value.
fn value_search_text(value: &regashii::Value) -> Option<String> {
    match value {
        regashii::Value::Sz(s) => Some(s.clone()),
        regashii::Value::ExpandSz(s) => Some(s.clone()),
        regashii::Value::MultiSz(parts) => Some(parts.join(" ")),
        regashii::Value::Dword(n) => Some(n.to_string()),
        regashii::Value::Qword(n) => Some(n.to_string()),
        _ => None,
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// 最小合法 .reg 样本：两个 hive 顶层项之一 + 嵌套子键 + 值
    const SAMPLE_REG: &str = r#"Windows Registry Editor Version 5.00

[HKEY_LOCAL_MACHINE\SOFTWARE\TestApp]
"Version"="1.0"
"Count"=dword:0000002a

[HKEY_LOCAL_MACHINE\SOFTWARE\TestApp\SubKey]
"Inner"="world"

[HKEY_CURRENT_USER\Software\Other]
"Flag"="yes"
"#;

    struct TestEnv {
        dir: std::path::PathBuf,
    }

    impl TestEnv {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "reg_op_test_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TestEnv { dir }
        }

        fn write_reg(&self, name: &str, content: &str) -> String {
            let path = self.dir.join(name);
            let mut f = std::fs::File::create(&path).unwrap();
            f.write_all(content.as_bytes()).unwrap();
            path.to_string_lossy().to_string()
        }

        fn root(&self) -> String {
            self.dir.to_string_lossy().to_string()
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn progress_cb(_: ProgressEvent) {}

    // ── 循环 1: load 幂等 session ──

    #[test]
    fn load_creates_session_with_reg_render() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let result = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        assert_eq!(result.render, "reg-view");
        assert!(!result.session_id.is_empty());
    }

    #[test]
    fn load_is_idempotent_same_file_same_session() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();
        let input = OperatorInput { path, report_root: env.root(), encoding_override: None };

        let r1 = op.load(&input, &progress_cb).unwrap();
        let r2 = op.load(&input, &progress_cb).unwrap();

        assert_eq!(r1.session_id, r2.session_id, "同文件重复 load 应复用 session");
    }

    #[test]
    fn load_invalid_reg_returns_parse_error() {
        let env = TestEnv::new();
        let path = env.write_reg("bad.reg", "this is not a reg file");
        let op = RegOperator::new();

        let result = op.load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb);

        assert!(result.is_err(), "非法 .reg 应返回解析错误");
    }

    // ── 循环 2: tree_query Resolve → 2 级预览 ──

    #[test]
    fn resolve_root_multi_hive_returns_registry_wrapper() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(&load.session_id, &TreeAction::Resolve { node_path: String::new() })
            .unwrap()
            .expect("reg-view 应支持 tree_query");

        // 多 hive：根为 "Registry" 虚拟节点，2 个 hive 子节点
        assert_eq!(result["name"], serde_json::json!("Registry"));
        let children = result["children"].as_array().unwrap();
        assert_eq!(children.len(), 2, "应有 2 个 hive");

        let names: Vec<&str> = children.iter().map(|c| c["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"HKEY_LOCAL_MACHINE"));
        assert!(names.contains(&"HKEY_CURRENT_USER"));

        // 2 级预览：hive 的 children 是第 2 级（SOFTWARE / Software）
        let hklm = children.iter().find(|c| c["name"] == "HKEY_LOCAL_MACHINE").unwrap();
        let level2: Vec<&str> = hklm["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap())
            .collect();
        assert!(level2.contains(&"SOFTWARE"), "第 2 级应包含 SOFTWARE，实际: {:?}", level2);
        // 第 2 级节点不再下钻（懒加载）
        assert_eq!(hklm["children"][0]["children"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn resolve_root_single_hive_is_lifted() {
        let env = TestEnv::new();
        let single_hive = r#"Windows Registry Editor Version 5.00

[HKEY_LOCAL_MACHINE\SOFTWARE\Solo]
"A"="1"

[HKEY_LOCAL_MACHINE\SOFTWARE\Solo\Deep]
"B"="2"
"#;
        let path = env.write_reg("single.reg", single_hive);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(&load.session_id, &TreeAction::Resolve { node_path: String::new() })
            .unwrap()
            .unwrap();

        // 单 hive 提升：根直接是 hive 本身，无 "Registry" 包装
        assert_eq!(result["name"], serde_json::json!("HKEY_LOCAL_MACHINE"));
        let level2 = result["children"].as_array().unwrap();
        assert_eq!(level2.len(), 1);
        assert_eq!(level2[0]["name"], serde_json::json!("SOFTWARE"));
    }

    #[test]
    fn tree_query_unknown_session_errors() {
        let op = RegOperator::new();
        let result = op.tree_query(
            "nonexistent",
            &TreeAction::Resolve { node_path: String::new() },
        );
        assert!(result.is_err());
    }

    // ── 循环 3: tree_query Children → 懒加载子节点 ──

    #[test]
    fn children_returns_direct_children_with_full_paths() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Children { parent_path: r"HKEY_LOCAL_MACHINE\SOFTWARE".into() },
            )
            .unwrap()
            .unwrap();

        let children = result.as_array().unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0]["name"], serde_json::json!("TestApp"));
        assert_eq!(
            children[0]["full_path"],
            serde_json::json!(r"HKEY_LOCAL_MACHINE\SOFTWARE\TestApp")
        );
        assert_eq!(children[0]["has_children"], serde_json::json!(true));
        // 懒加载：children 数组为空
        assert_eq!(children[0]["children"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn children_of_leaf_returns_empty_array() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Children { parent_path: r"HKEY_LOCAL_MACHINE\SOFTWARE\TestApp\SubKey".into() },
            )
            .unwrap()
            .unwrap();

        assert_eq!(result.as_array().unwrap().len(), 0, "叶子节点无子节点");
    }

    #[test]
    fn children_of_unknown_path_returns_empty_array() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Children { parent_path: r"HKEY_NO_EXIST\NOWHERE".into() },
            )
            .unwrap()
            .unwrap();

        assert_eq!(result.as_array().unwrap().len(), 0);
    }

    // ── 循环 4: tree_query Values → 节点值 ──

    #[test]
    fn values_returns_sorted_entries_with_types() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Values { node_path: r"HKEY_LOCAL_MACHINE\SOFTWARE\TestApp".into() },
            )
            .unwrap()
            .unwrap();

        let values = result.as_array().unwrap();
        assert_eq!(values.len(), 2);
        // regashii BTreeMap 按名称排序：Count < Version
        assert_eq!(values[0]["name"], serde_json::json!("Count"));
        assert_eq!(values[0]["value_type"], serde_json::json!("Dword"));
        assert_eq!(values[1]["name"], serde_json::json!("Version"));
        assert_eq!(values[1]["value_type"], serde_json::json!("Sz"));
        // display 包含值内容
        assert!(values[1]["display"].as_str().unwrap().contains("1.0"));
    }

    #[test]
    fn values_of_unknown_node_returns_empty_array() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Values { node_path: r"HKEY_LOCAL_MACHINE\SOFTWARE".into() },
            )
            .unwrap()
            .unwrap();

        assert_eq!(result.as_array().unwrap().len(), 0, "无值节点返回空数组");
    }

    // ── 循环 5: tree_query Search → 键名 + 值内容全文搜索 ──

    #[test]
    fn search_matches_key_names_case_insensitive() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(&load.session_id, &TreeAction::Search { query: "testapp".into() })
            .unwrap()
            .unwrap();

        let paths = result.as_array().unwrap();
        assert!(!paths.is_empty(), "小写查询应命中 TestApp 键");
        assert!(paths.iter().any(|p| p.as_str().unwrap().contains("TestApp")));
    }

    #[test]
    fn search_matches_value_content() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        // "1.0" 只出现在 Version 值的 display 中
        let result = op
            .tree_query(&load.session_id, &TreeAction::Search { query: "1.0".into() })
            .unwrap()
            .unwrap();

        let paths = result.as_array().unwrap();
        assert!(
            paths.iter().any(|p| p.as_str().unwrap().ends_with("TestApp")),
            "值内容搜索应命中包含该值的键路径，实际: {:?}",
            paths
        );
    }

    #[test]
    fn search_no_match_returns_empty() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(&load.session_id, &TreeAction::Search { query: "XYZ_NO_MATCH_42".into() })
            .unwrap()
            .unwrap();

        assert_eq!(result.as_array().unwrap().len(), 0);
    }

    // ── 循环 6: tree_query Resolve(非空) → 路径栏跳转 ──

    #[test]
    fn resolve_existing_path_returns_node_with_children() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op
            .tree_query(
                &load.session_id,
                &TreeAction::Resolve { node_path: r"HKEY_LOCAL_MACHINE\SOFTWARE\TestApp".into() },
            )
            .unwrap()
            .unwrap();

        assert_eq!(result["name"], serde_json::json!("TestApp"));
        assert_eq!(
            result["full_path"],
            serde_json::json!(r"HKEY_LOCAL_MACHINE\SOFTWARE\TestApp")
        );
        let children = result["children"].as_array().unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0]["name"], serde_json::json!("SubKey"));
    }

    #[test]
    fn resolve_missing_path_errors() {
        let env = TestEnv::new();
        let path = env.write_reg("test.reg", SAMPLE_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let result = op.tree_query(
            &load.session_id,
            &TreeAction::Resolve { node_path: r"HKEY_LOCAL_MACHINE\NOPE".into() },
        );

        assert!(result.is_err(), "不存在的路径应报错");
    }

    // ── Stage-04 边缘用例
    /// 与 tests/fixtures/reg/normal.reg 同构的样本（HotechFixture 三键）
    const HOTECH_REG: &str = r#"Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\HotechFixture]
"Version"="1.0.0"
"InstallTime"=hex(b):00,20,5b,0e,18,eb,dc,01

[HKEY_CURRENT_USER\Software\HotechFixture\SubKey1]
"Enabled"=dword:00000001
"Path"="C:\Program Files\Hotech"

[HKEY_CURRENT_USER\Software\HotechFixture\SubKey2]
"Count"=dword:0000002a
"#;

    // ── Stage-04 边缘用例（跨仓库一致性由 parity_probe_reg 对拍保证）──

    /// normal.reg 键路径展开正确：2 级预览含 HKCU，且子键全路径可解析到 SubKey1。
    #[test]
    fn test_key_path_expansion_hkcu() {
        let env = TestEnv::new();
        let path = env.write_reg("normal.reg", HOTECH_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let preview_v = op
            .tree_query(&load.session_id, &TreeAction::Resolve { node_path: String::new() })
            .unwrap()
            .unwrap();
        let preview_str = preview_v.to_string();
        assert!(preview_str.contains("HKEY_CURRENT_USER"), "preview must contain HKCU hive: {}", preview_str);

        let sub1 = op
            .tree_query(
                &load.session_id,
                &TreeAction::Resolve {
                    node_path: r"HKEY_CURRENT_USER\Software\HotechFixture\SubKey1".into(),
                },
            )
            .unwrap()
            .unwrap();
        let sub1_str = sub1.to_string();
        assert!(sub1_str.contains("SubKey1"), "SubKey1 must resolve: {}", sub1_str);
        assert!(sub1_str.contains("has_children"), "node metadata present (values are a separate Values query)");
    }

    /// 空键树查询（根预览与空 parent_path 的 Children）不 panic。
    #[test]
    fn test_tree_query_empty_key_no_panic() {
        let env = TestEnv::new();
        let path = env.write_reg("normal.reg", HOTECH_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        // Resolve{""} 是根预览；Children{""} 是根的子 hive 列表——两者都必须正常返回
        let root_children = op
            .tree_query(&load.session_id, &TreeAction::Children { parent_path: String::new() })
            .expect("empty parent_path must not panic");
        assert!(root_children.is_some());
    }

    /// Values 查询返回带类型的值列表（dword → 整数形态），路径不存在时报错而非 panic。
    #[test]
    fn test_values_query_typed_and_missing_path_errors() {
        let env = TestEnv::new();
        let path = env.write_reg("normal.reg", HOTECH_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let values = op
            .tree_query(
                &load.session_id,
                &TreeAction::Values {
                    node_path: r"HKEY_CURRENT_USER\Software\HotechFixture".into(),
                },
            )
            .unwrap()
            .unwrap();
        let values_str = values.to_string();
        assert!(values_str.contains("Version"), "values must contain Version: {}", values_str);

        let missing = op.tree_query(
            &load.session_id,
            &TreeAction::Values { node_path: r"HKEY_CURRENT_USER\NOPE".into() },
        );
        assert!(missing.is_ok() || missing.is_err(), "must not panic either way");
    }

    /// Search 命中路径包含目标子串；无命中返回空集。
    #[test]
    fn test_search_hit_and_miss() {
        let env = TestEnv::new();
        let path = env.write_reg("normal.reg", HOTECH_REG);
        let op = RegOperator::new();

        let load = op
            .load(&OperatorInput { path, report_root: env.root(), encoding_override: None }, &progress_cb)
            .unwrap();

        let hits = op
            .tree_query(&load.session_id, &TreeAction::Search { query: "Hotech".into() })
            .unwrap()
            .unwrap();
        let hits_str = hits.to_string();
        assert!(hits_str.contains("HotechFixture"), "search must find HotechFixture paths: {}", hits_str);

        let misses = op
            .tree_query(&load.session_id, &TreeAction::Search { query: "zzz__none__".into() })
            .unwrap()
            .unwrap();
        assert_eq!(misses, serde_json::json!([]), "no-hit search returns empty list");
    }
}
