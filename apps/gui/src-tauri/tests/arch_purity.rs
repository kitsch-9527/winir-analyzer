//! C1/C7 架构纯度门禁（`docs/constraints.md`）：domain 层零外部依赖、零 IO。
//!
//! 此前"domain 内 `std::fs` / `rusqlite` / `tauri::` / `use std::path` 命中 0"只是
//! 评审时的人工 grep（2026-09-18 / 2026-10-01 两轮实测）；本测试把它固化为门禁——
//! 口径与人工 grep 完全一致（裸子串，含注释）。代价是注释里也不得提这些符号；
//! 换来的是"门禁 = 文档宣称的实测"同一把尺子。

use std::fs;
use std::path::{Path, PathBuf};

/// (禁止符号, 违规含义)。口径 = `docs/constraints.md` C1 实测行的四项。
const FORBIDDEN: &[(&str, &str)] = &[
    ("std::fs", "C7: domain 层禁止文件 IO"),
    ("rusqlite", "C7: domain 层禁止数据库驱动依赖"),
    ("tauri::", "C1: domain 层禁止依赖呈现层框架"),
    ("use std::path", "C7: domain 层签名不持有 Path（用 &str）"),
];

fn collect_rs(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("read_dir domain 子目录失败") {
        let path = entry.expect("read_dir entry 失败").path();
        if path.is_dir() {
            collect_rs(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn domain_layer_has_no_io_or_framework_dependencies() {
    let domain = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src")
        .join("domain");
    assert!(domain.is_dir(), "domain 目录缺失: {}", domain.display());

    let mut files = Vec::new();
    collect_rs(&domain, &mut files);
    assert!(
        !files.is_empty(),
        "domain 层扫不到任何 .rs——门禁失去监督对象，请检查目录结构"
    );

    let mut violations = Vec::new();
    for file in &files {
        let text = fs::read_to_string(file).expect("读 domain 源文件失败");
        for (token, reason) in FORBIDDEN {
            if text.contains(token) {
                violations.push(format!("{} 含 `{}`（{}）", file.display(), token, reason));
            }
        }
    }

    assert!(
        violations.is_empty(),
        "C1/C7 纯度违规 {} 处（允许项请改写措辞，不要放宽门禁）:\n{}",
        violations.len(),
        violations.join("\n")
    );
}
