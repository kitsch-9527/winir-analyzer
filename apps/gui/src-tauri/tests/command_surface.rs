//! 命令面契约门禁（task-17，2026-10-02）：注册命令集 ≡ 前端调用集。
//!
//! 经典解法（YAGNI / API 面积单一真相）：注册但前端从不调用的命令是死代码，
//! 会静默扩大攻击面与维护面；前端调用但未注册的命令（typo）则必然运行时失败。
//! 两个方向都由本测试看护。
//!
//! 口径：
//! - registered = `lib.rs` `generate_handler![…]` 块内每行末段标识符（`//` 注释行跳过）；
//! - literal_seen = 该命令名字符串出现在 `apps/gui/src` 产品代码（`.test.` 文件不计）任何位置
//!   ——前端有直接 `invoke("x")` 与动态 cmd 变量（pipelines/sqlite.ts）两种形态，
//!   字面量在场是两者的公共必要条件；
//! - direct_invoke = 前端 `invoke…("x"` 字面直调形态，用于反向 typo 守卫。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

/// 注册但允许前端无调用的命令白名单（必须附理由，评审可见）。
const ALLOWLIST: &[(&str, &str)] = &[(
    "take_startup_archive_path",
    "README 承诺的 `--path` 启动参数消费口（拖拽/选文件分流前的命令行入口）",
)];

fn lib_rs() -> String {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs"),
    )
    .expect("读取 lib.rs 失败")
}

fn parse_registered(source: &str) -> BTreeSet<String> {
    let block = source
        .split("generate_handler!")
        .nth(1)
        .expect("lib.rs 中找不到 generate_handler!");
    let block = block.split("]").next().expect("generate_handler 块未闭合");
    block
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && l.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
        .filter_map(|l| l.trim_end_matches(',').rsplit("::").next())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

fn collect_frontend_sources(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("read_dir apps/gui/src 失败") {
        let path = entry.expect("read_dir entry 失败").path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if path.is_dir() {
            collect_frontend_sources(&path, out);
        } else if (name.ends_with(".ts") || name.ends_with(".tsx")) && !name.contains(".test.") {
            out.push(path);
        }
    }
}

#[test]
fn registered_commands_are_covered_by_frontend_or_allowlist() {
    let registered = parse_registered(&lib_rs());
    assert!(
        registered.len() >= 15,
        "注册命令数异常（{}）——解析器可能失效",
        registered.len()
    );

    let gui_src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../apps/gui/src");
    let mut sources = Vec::new();
    collect_frontend_sources(&gui_src, &mut sources);
    assert!(!sources.is_empty(), "扫不到前端源码");

    let bodies: Vec<String> = sources
        .iter()
        .map(|p| fs::read_to_string(p).unwrap_or_default())
        .collect();

    // 方向一：registered − literal_seen ⊆ allowlist（死注册守卫）
    let mut dead: Vec<String> = registered
        .iter()
        .filter(|cmd| !bodies.iter().any(|b| b.contains(cmd.as_str())))
        .filter(|cmd| !ALLOWLIST.iter().any(|(name, _)| name == cmd))
        .cloned()
        .collect();
    if !dead.is_empty() {
        dead.sort();
        panic!(
            "注册但前端零调用的死命令 {} 个（删除或进 ALLOWLIST 并附理由）:\n  {}",
            dead.len(),
            dead.join("\n  ")
        );
    }

    // 方向二：direct_invoke − registered = ∅（typo 守卫）
    let mut typo: Vec<String> = Vec::new();
    for body in &bodies {
        let bytes = body.as_bytes();
        let mut i = 0;
        while let Some(pos) = body[i..].find("invoke") {
            let start = i + pos;
            // 只认标识符边界（避免 match invokeXxx 之类）
            let before_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
            i = start + "invoke".len();
            if !before_ok {
                continue;
            }
            // 跳过可选泛型 invoke<...>(
            let mut j = i;
            let rest = &body[j..];
            if let Some(stripped) = rest.strip_prefix("<") {
                if let Some(close) = stripped.find(">(") {
                    j = j + 1 + close + 2; // 指向 "(" 之后
                } else {
                    continue;
                }
            }
            let rest = &body[j..];
            let rest = rest.trim_start();
            if !rest.starts_with('"') {
                continue;
            }
            if let Some(end) = rest[1..].find('"') {
                let cmd = &rest[1..1 + end];
                if cmd.chars().all(|c| c.is_ascii_lowercase() || c == '_')
                    && !cmd.is_empty()
                    && !registered.contains(cmd)
                {
                    typo.push(cmd.to_string());
                }
            }
        }
    }
    typo.sort();
    typo.dedup();
    assert!(
        typo.is_empty(),
        "前端直调了未注册的命令 {} 个（typo 或漏注册）:\n  {}",
        typo.len(),
        typo.join("\n  ")
    );
}
