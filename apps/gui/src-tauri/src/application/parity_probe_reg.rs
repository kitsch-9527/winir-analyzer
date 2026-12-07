//! Stage-04 对拍探针（新侧）：reg_operator tree_query → `out/parity/reg/new/`
//!
//! 运行：`cargo test --lib parity_probe_reg`（随常规测试自动触发）
//! 输出 schema（旧侧 command 形状；RegNode/RegValue 序列化自同一 domain/reg.rs）：
//!   <fixture>.preview.json            = load 后的 2 级预览 RegNode 或 {"error"}
//!   children_<path>.json              = Children{parent_path} → Vec<RegNode>
//!   values_<path>.json                = Values{node_path} → Vec<RegValue>
//!   resolve_<path>.json               = Resolve{node_path} → RegNode
//!   search_<q>.json                   = Search{query} → Vec<String>
//! 路径中的 `\` 在文件名里替换为 `_`。child_index 子列表已排序去重（确定性输出）。

use std::fs;
use std::path::Path;

use hotech_operator_sdk::{Operator, OperatorInput, TreeAction};

fn main_repo() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("manifest ancestors")
        .to_path_buf()
}

fn write_json(dir: &Path, name: &str, value: serde_json::Value) {
    fs::create_dir_all(dir).expect("create out dir");
    fs::write(dir.join(name), serde_json::to_string(&value).expect("serialize")).expect("write json");
}

#[test]
fn parity_probe_reg_new_side() {
    let repo = main_repo();
    let fixtures_dir = std::env::var("PARITY_FIXTURES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("tests/fixtures/reg"));
    let out_dir = std::env::var("PARITY_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("out/parity/reg/new"));

    if !fixtures_dir.exists() {
        eprintln!("parity probe: fixtures dir missing, skipped: {}", fixtures_dir.display());
        return;
    }

    let progress = |_: hotech_operator_sdk::ProgressEvent| {};

    // 每个 fixture 的树动作表（路径用 reg 全路径）
    let actions: Vec<(&str, String, &str)> = vec![
        ("children_HKEY_CURRENT_USER_Software", "HKEY_CURRENT_USER\\Software".into(), "children"),
        ("values_HKEY_CURRENT_USER_Software_HotechFixture", "HKEY_CURRENT_USER\\Software\\HotechFixture".into(), "values"),
        ("resolve_HKEY_CURRENT_USER_Software_HotechFixture_SubKey1", "HKEY_CURRENT_USER\\Software\\HotechFixture\\SubKey1".into(), "resolve"),
        ("search_Hotech", "Hotech".into(), "search"),
    ];

    for fixture in ["normal.reg", "broken.reg"] {
        let path = fixtures_dir.join(fixture);
        if !path.exists() {
            eprintln!("parity probe: fixture missing, skipped: {}", path.display());
            continue;
        }
        let op = crate::application::operators::RegOperator::new();
        let input = OperatorInput {
            path: path.to_string_lossy().to_string(),
            report_root: path.parent().unwrap().to_string_lossy().to_string(),
            encoding_override: None,
        };

        let load = match op.load(&input, &progress) {
            Ok(l) => l,
            Err(e) => {
                write_json(&out_dir, &format!("{}.preview.json", fixture), serde_json::json!({ "error": e.to_string() }));
                continue;
            }
        };

        // preview = Resolve{node_path: ""}
        match op.tree_query(&load.session_id, &TreeAction::Resolve { node_path: String::new() }) {
            Ok(Some(v)) => write_json(&out_dir, &format!("{}.preview.json", fixture), v),
            Ok(None) => write_json(&out_dir, &format!("{}.preview.json", fixture), serde_json::json!({ "error": "no result" })),
            Err(e) => write_json(&out_dir, &format!("{}.preview.json", fixture), serde_json::json!({ "error": e.to_string() })),
        }

        for (label, arg, kind) in &actions {
            let action = match *kind {
                "children" => TreeAction::Children { parent_path: arg.clone() },
                "values" => TreeAction::Values { node_path: arg.clone() },
                "resolve" => TreeAction::Resolve { node_path: arg.clone() },
                _ => TreeAction::Search { query: arg.clone() },
            };
            match op.tree_query(&load.session_id, &action) {
                Ok(Some(v)) => write_json(&out_dir, &format!("{}.{}.json", fixture, label), v),
                Ok(None) => write_json(&out_dir, &format!("{}.{}.json", fixture, label), serde_json::json!({ "error": "no result" })),
                Err(e) => write_json(&out_dir, &format!("{}.{}.json", fixture, label), serde_json::json!({ "error": e.to_string() })),
            }
        }
    }
}
