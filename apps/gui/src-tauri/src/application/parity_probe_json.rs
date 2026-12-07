//! Stage-03 对拍探针（新侧）：json_operator → `out/parity/json/new/`
//!
//! 运行：`cargo test --lib parity_probe_json`（随常规测试自动触发）
//! 输出 schema（以旧侧 flatten_json 核心为基准、投影到算子契约）：
//!   <fixture>.parse.json  = {"columns":[{"name","type"}],"rows":[[str]]} 或 {"error"}
//!   <fixture>.q_<case>.json = {"rows":[[str]],"total","offset","limit"}
//! 约定：CellValue::Null → ""，Integer/Number → to_string（与 JsonTable::from_table_data 同一映射）；
//! col_type 归一为 "integer"/"number"/"string"。column_value_counts 为旧侧独有，不入 schema。

use std::fs;
use std::path::Path;

use hotech_operator_sdk::{Operator, OperatorInput, QueryParams};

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
fn parity_probe_json_new_side() {
    let repo = main_repo();
    let fixtures_dir = std::env::var("PARITY_FIXTURES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("tests/fixtures/json"));
    let out_dir = std::env::var("PARITY_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("out/parity/json/new"));

    if !fixtures_dir.exists() {
        eprintln!("parity probe: fixtures dir missing, skipped: {}", fixtures_dir.display());
        return;
    }

    let progress = |_: hotech_operator_sdk::ProgressEvent| {};
    let mut fixtures: Vec<(String, std::path::PathBuf)> = vec![
        ("normal.json".into(), fixtures_dir.join("normal.json")),
        ("broken.json".into(), fixtures_dir.join("broken.json")),
    ];
    // backup-tree.json 以路径引用（不复制进 fixtures）
    let backup = repo.join("apps/gui/public/test-data/backup-tree.json");
    if backup.exists() {
        fixtures.push(("backup-tree.json".into(), backup));
    }

    for (name, path) in fixtures {
        if !path.exists() {
            eprintln!("parity probe: fixture missing, skipped: {}", path.display());
            continue;
        }
        let op = crate::application::operators::JsonOperator::new();
        let input = OperatorInput {
            path: path.to_string_lossy().to_string(),
            report_root: path.parent().unwrap().to_string_lossy().to_string(),
            encoding_override: None,
        };

        let load = match op.load(&input, &progress) {
            Ok(l) => l,
            Err(e) => {
                write_json(&out_dir, &format!("{}.parse.json", name), serde_json::json!({ "error": e.to_string() }));
                continue;
            }
        };

        // parse 轴 = 全量查询投影
        let all = op
            .query(&load.session_id, &QueryParams { offset: 0, limit: 1_000_000, sort: None, filter: None, search: None })
            .expect("probe query all");
        let columns: Vec<serde_json::Value> = all
            .columns
            .iter()
            .map(|c| {
                let t = match c.col_type {
                    hotech_operator_sdk::ColumnType::Integer => "integer",
                    hotech_operator_sdk::ColumnType::Number => "number",
                    _ => "string",
                };
                serde_json::json!({ "name": c.name, "type": t })
            })
            .collect();
        write_json(
            &out_dir,
            &format!("{}.parse.json", name),
            serde_json::json!({ "columns": columns, "rows": all.rows }),
        );

        // 查询轴：旧 json 路径为一次性解析直出（无后端 store），可对拍的是 all 全量与 page 窗口；
        // 排序/搜索逻辑与 csv 算子同源（同一 in-memory table 实现），已由 stage-01 对拍覆盖。
        let col_names: Vec<String> = all.columns.iter().map(|c| c.name.clone()).collect();
        let _ = col_names; // 列名仅用于 parse 轴输出
        let cases: Vec<(&str, usize, usize)> = vec![("all", 0, 1_000_000), ("page", 5, 10)];

        for (case, offset, limit) in cases {
            match op.query(&load.session_id, &QueryParams { offset, limit, sort: None, filter: None, search: None }) {
                Ok(r) => write_json(
                    &out_dir,
                    &format!("{}.q_{}.json", name, case),
                    serde_json::json!({ "rows": r.rows, "total": r.total, "offset": r.offset, "limit": r.limit }),
                ),
                Err(e) => write_json(
                    &out_dir,
                    &format!("{}.q_{}.json", name, case),
                    serde_json::json!({ "error": e.to_string() }),
                ),
            }
        }
    }
}
