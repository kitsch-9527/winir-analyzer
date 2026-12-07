//! Stage-01 对拍探针（新侧）：csv_operator → `out/parity/csv/new/`
//!
//! 运行：`cargo test --lib parity_probe` （随常规测试自动触发）
//! 与 ../hotech-old 侧的同名探针保持**逐字段一致**的输出 schema：
//!   <fixture>.parse.json  = {"header":[...], "rows":[[...]]} 或 {"error": "..."}
//!   <fixture>.q_<case>.json = {"rows":[...], "total":N, "offset":O, "limit":L}
//! 目录可用环境变量覆盖：PARITY_OUT_DIR、PARITY_FIXTURES（csv 小样本目录）。

use std::fs;
use std::path::Path;

use hotech_operator_sdk::{Operator, OperatorInput, QueryParams, SortOrder, SortSpec};

type Case = (&'static str, Option<usize>, bool, Option<&'static str>, usize, usize);

/// 与旧侧探针保持同步的查询用例表：(case 名, 排序列索引, 是否降序, 搜索词, offset, limit)
fn cases_for(cols: usize) -> Vec<Case> {
    let mut v: Vec<Case> = vec![("all", None, false, None, 0, 1_000_000)];
    if cols > 0 {
        v.push(("sort_asc_c0", Some(0), false, None, 0, 1_000_000));
    }
    match cols {
        c if c > 3 => {
            v.push(("sort_asc_c1", Some(1), false, None, 0, 1_000_000));
            v.push(("sort_asc_c2", Some(2), false, None, 0, 1_000_000));
            v.push(("sort_asc_c3", Some(3), false, None, 0, 1_000_000));
            v.push(("sort_desc_c1", Some(1), true, None, 0, 1_000_000));
        }
        1 => {}
        _ => {}
    }
    v.push(("search_hit", None, false, Some("DEBUG"), 0, 1_000_000));
    v.push(("search_miss", None, false, Some("zzz__none__"), 0, 1_000_000));
    v.push(("page", None, false, None, 5, 10));
    v
}

fn main_repo() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("manifest ancestors")
        .to_path_buf()
}

fn write_json(dir: &Path, name: &str, value: serde_json::Value) {
    fs::create_dir_all(dir).expect("create out dir");
    let path = dir.join(name);
    fs::write(path, serde_json::to_string(&value).expect("serialize")).expect("write json");
}

#[test]
fn parity_probe_csv_new_side() {
    let repo = main_repo();
    let fixtures_dir = std::env::var("PARITY_FIXTURES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("tests/fixtures/csv"));
    let out_dir = std::env::var("PARITY_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("out/parity/csv/new"));

    if !fixtures_dir.exists() {
        eprintln!("parity probe: fixtures dir missing, skipped: {}", fixtures_dir.display());
        return;
    }

    let progress = |_: hotech_operator_sdk::ProgressEvent| {};

    // (fixture 文件名, 是否存在)
    let fixtures = [
        ("normal.csv", fixtures_dir.join("normal.csv")),
        ("empty.csv", fixtures_dir.join("empty.csv")),
        ("broken.csv", fixtures_dir.join("broken.csv")),
        ("gbk.csv", fixtures_dir.join("gbk.csv")),
        ("100k-lines.csv", repo.join("apps/gui/public/test-data/100k-lines.csv")),
    ];

    for (name, path) in fixtures {
        if !path.exists() {
            eprintln!("parity probe: fixture missing, skipped: {}", path.display());
            continue;
        }
        let op = crate::application::operators::CsvOperator::new();
        let input = OperatorInput {
            path: path.to_string_lossy().to_string(),
            report_root: path.parent().unwrap().to_string_lossy().to_string(),
            encoding_override: None,
        };

        // ── parse axis ──
        let load = match op.load(&input, &progress) {
            Ok(l) => l,
            Err(e) => {
                write_json(&out_dir, &format!("{}.parse.json", name), serde_json::json!({ "error": e.to_string() }));
                continue;
            }
        };

        let all = op
            .query(&load.session_id, &QueryParams { offset: 0, limit: 1_000_000, sort: None, filter: None, search: None })
            .expect("probe query all");
        let header: Vec<String> = all.columns.iter().map(|c| c.name.clone()).collect();
        let rows: Vec<Vec<String>> = all
            .rows
            .iter()
            .map(|r| r.iter().map(|c| match c { serde_json::Value::String(s) => s.clone(), other => other.to_string() }).collect())
            .collect();
        write_json(&out_dir, &format!("{}.parse.json", name), serde_json::json!({ "header": header, "rows": rows }));

        // ── query axis（列名唯一才生成排序用例，避免新旧索引/名字语义错位）──
        let mut seen = std::collections::HashSet::new();
        let unique_header = header.iter().all(|h| seen.insert(h.as_str()));
        for (case, col, desc, search, offset, limit) in cases_for(header.len()) {
            if let Some(i) = col {
                if !unique_header || i >= header.len() {
                    continue;
                }
            }
            let sort = col.map(|i| SortSpec { field: header[i].clone(), order: if desc { SortOrder::Desc } else { SortOrder::Asc } });
            let r = op.query(
                &load.session_id,
                &QueryParams {
                    offset,
                    limit,
                    sort,
                    filter: None,
                    search: search.map(|s| s.to_string()),
                },
            )
            .expect("probe query case");
            write_json(
                &out_dir,
                &format!("{}.q_{}.json", name, case),
                serde_json::json!({ "rows": r.rows, "total": r.total, "offset": r.offset, "limit": r.limit }),
            );
        }
    }
}
