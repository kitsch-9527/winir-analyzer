//! Stage-02 快照探针（text 算子，唯一路径）：text_operator → `out/parity/text/new/`
//!
//! 运行：`cargo test --lib parity_probe_text`（随常规测试自动触发）
//! 输出 schema（**本快照即当前唯一事实源**：text 迁移已于 2026-09-14 收口，
//! 旧侧 4 条 Tauri 命令已从 `invoke_handler!` 摘除，不再存在"旧侧基准"可比）：
//!   <fixture>.meta.json          = {"total_lines","total_bytes","encoding"} 或 {"error"}
//!   <fixture>.lines_<o>_<l>.json = {"rows":[[line]...],"total","offset","limit"} 或 {"error"}
//! 说明：搜索仍不进快照——算子路径的 `operator_search` 不发进度事件，且 SDK 的
//! `Operator::search()` 不接受进度回调（见 docs/architecture-review-2026-09-14.md 的 H1c）。
//! 目录可用环境变量覆盖：PARITY_OUT_DIR、PARITY_FIXTURES。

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
fn parity_probe_text_new_side() {
    let repo = main_repo();
    let fixtures_dir = std::env::var("PARITY_FIXTURES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("tests/fixtures/text"));
    let out_dir = std::env::var("PARITY_OUT_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| repo.join("out/parity/text/new"));

    if !fixtures_dir.exists() {
        eprintln!("parity probe: fixtures dir missing, skipped: {}", fixtures_dir.display());
        return;
    }

    let progress = |_: hotech_operator_sdk::ProgressEvent| {};
    let fixtures = [
        ("normal.txt", fixtures_dir.join("normal.txt")),
        ("empty.txt", fixtures_dir.join("empty.txt")),
        ("binary-ish.txt", fixtures_dir.join("binary-ish.txt")),
        ("100k-lines.txt", repo.join("apps/gui/public/test-data/100k-lines.txt")),
    ];

    for (name, path) in fixtures {
        if !path.exists() {
            eprintln!("parity probe: fixture missing, skipped: {}", path.display());
            continue;
        }
        let op = crate::application::operators::TextOperator::new();
        let input = OperatorInput {
            path: path.to_string_lossy().to_string(),
            report_root: path.parent().unwrap().to_string_lossy().to_string(),
            encoding_override: None,
        };

        let load = match op.load(&input, &progress) {
            Ok(l) => l,
            Err(e) => {
                write_json(&out_dir, &format!("{}.meta.json", name), serde_json::json!({ "error": e.to_string() }));
                continue;
            }
        };

        let meta = op.meta(&load.session_id).expect("probe meta").expect("meta present");
        // 只保留算子契约暴露的 3 字段（旧侧 TextMeta 另有 encoding_confidence/estimated_lines）
        let meta = serde_json::json!({
            "total_lines": meta["total_lines"],
            "total_bytes": meta["total_bytes"],
            "encoding": meta["encoding"],
        });
        write_json(&out_dir, &format!("{}.meta.json", name), meta);

        for (offset, limit) in [(0u64, 100u64), (5, 10), (1_000_000, 100)] {
            match op.query(
                &load.session_id,
                &QueryParams { offset: offset as usize, limit: limit as usize, sort: None, filter: None, search: None },
            ) {
                Ok(r) => write_json(
                    &out_dir,
                    &format!("{}.lines_{}_{}.json", name, offset, limit),
                    serde_json::json!({ "rows": r.rows, "total": r.total, "offset": r.offset, "limit": r.limit }),
                ),
                Err(e) => write_json(
                    &out_dir,
                    &format!("{}.lines_{}_{}.json", name, offset, limit),
                    serde_json::json!({ "error": e.to_string() }),
                ),
            }
        }
    }
}
