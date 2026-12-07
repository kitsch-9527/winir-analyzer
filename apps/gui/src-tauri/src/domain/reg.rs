use ts_rs::TS;

/// Registry value type — mirrors regashii::Value semantics for GUI display.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub enum RegValueType {
    Sz,
    ExpandSz,
    MultiSz,
    Dword,
    Qword,
    Binary,
    Hex,
}

/// A single registry value entry, already serialized for display.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct RegValue {
    pub name: String,
    pub value_type: RegValueType,
    pub display: String,
}

/// A node in the registry tree, recursively nested.
/// In lazy-load mode, `children` may be empty even when `has_children` is true
/// (the actual children are fetched on demand via `query_reg_children`).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct RegNode {
    pub name: String,
    pub full_path: String,
    pub has_children: bool,
    pub children: Vec<RegNode>,
    pub values: Vec<RegValue>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TB1: Verify RegNode has_children field reflects child existence.
    #[test]
    fn test_reg_node_has_children() {
        let leaf = RegNode {
            name: "Leaf".into(),
            full_path: "Root\\Leaf".into(),
            has_children: false,
            children: vec![],
            values: vec![],
        };
        assert!(!leaf.has_children);

        let parent = RegNode {
            name: "Parent".into(),
            full_path: "Root".into(),
            has_children: true,
            children: vec![leaf],
            values: vec![],
        };
        assert!(parent.has_children);
    }

    /// TB1: Verify RegNode can be constructed and serialized.
    #[test]
    fn test_reg_node_construction_and_serialization() {
        let node = RegNode {
            name: "HKEY_CURRENT_USER".into(),
            full_path: "HKEY_CURRENT_USER".into(),
            has_children: true,
            children: vec![RegNode {
                name: "Software".into(),
                full_path: r"HKEY_CURRENT_USER\Software".into(),
                has_children: false,
                children: vec![],
                values: vec![RegValue {
                    name: "@".into(),
                    value_type: RegValueType::Sz,
                    display: "(default)".into(),
                }],
            }],
            values: vec![],
        };

        // Verify struct shape
        assert_eq!(node.name, "HKEY_CURRENT_USER");
        assert_eq!(node.children.len(), 1);
        assert_eq!(node.children[0].name, "Software");
        assert_eq!(node.children[0].values[0].name, "@");

        // Verify serialization includes has_children
        let json = serde_json::to_string(&node).expect("serialize");
        assert!(json.contains(r#""has_children":true"#));
        assert!(json.contains(r#""name":"HKEY_CURRENT_USER""#));
        assert!(json.contains(r#""full_path":"HKEY_CURRENT_USER\\Software""#));
        assert!(json.contains(r#""value_type":"Sz""#));
    }

    /// TB1: Verify RegValueType enum serializes to the expected string values.
    #[test]
    fn test_reg_value_type_serialization() {
        let cases = vec![
            (RegValueType::Sz, r#""Sz""#),
            (RegValueType::ExpandSz, r#""ExpandSz""#),
            (RegValueType::MultiSz, r#""MultiSz""#),
            (RegValueType::Dword, r#""Dword""#),
            (RegValueType::Qword, r#""Qword""#),
            (RegValueType::Binary, r#""Binary""#),
            (RegValueType::Hex, r#""Hex""#),
        ];
        for (variant, expected) in cases {
            let json = serde_json::to_string(&variant).expect("serialize");
            assert_eq!(json, expected, "RegValueType variant {:?}", variant);
        }
    }
}
