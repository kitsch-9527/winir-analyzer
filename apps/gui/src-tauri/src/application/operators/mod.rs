//! Operators module: contains all operator implementations.
//!
//! Operators are defined in their respective plugin directories.
//! This module re-exports them for use in the main app.

use std::path::PathBuf;

use hotech_operator_sdk::OperatorError;

// Re-export operators from plugins
// Each plugin's backend is included here for compilation
pub mod csv_operator;
pub mod evtx_operator;
pub mod json_operator;
pub mod reg_operator;
pub mod session_store;
pub mod text_operator;

pub use csv_operator::CsvOperator;
pub use evtx_operator::EvtxOperator;
pub use json_operator::JsonOperator;
pub use reg_operator::RegOperator;
pub use text_operator::TextOperator;

/// 解析并校验 `path` 必须落在 `report_root` 内部（路径穿越防护）。
///
/// 流程：canonicalize(root) → join(path) → canonicalize → `starts_with(root)`。
/// - 绝对路径同样过检：`Path::join` 遇绝对路径会整体替换，替换后的目标仍受
///   `starts_with` 约束；
/// - 目标不存在时无法 canonicalize，按越界拒绝（fail-closed）；
/// - 失败统一报 [`OperatorError::Internal`] 且消息含「路径越界」（对齐旧
///   file_reader 语义）；成功返回目标的 canonical 绝对路径。
pub(crate) fn resolve_within_root(
    report_root: &str,
    path: &str,
) -> Result<PathBuf, OperatorError> {
    let root = std::path::Path::new(report_root).canonicalize().map_err(|e| {
        OperatorError::Internal(format!("路径越界: {} (报告根无法解析: {})", path, e))
    })?;
    let canonical = root.join(path).canonicalize().map_err(|e| {
        OperatorError::Internal(format!("路径越界: {} ({}. 目标必须真实存在)", path, e))
    })?;
    if !canonical.starts_with(&root) {
        return Err(OperatorError::Internal(format!("路径越界: {}", path)));
    }
    Ok(canonical)
}

#[cfg(test)]
mod path_traversal_tests {
    //! 路径穿越防护回归测试：目录外**真实存在**的文件不得被算子读取
    //! （stage-09 escape 条目记录的安全隐患，对齐 text_store 的 safe_resolve）。

    use super::resolve_within_root;
    use super::{CsvOperator, EvtxOperator, JsonOperator, RegOperator};
    use hotech_operator_sdk::{LoadResult, Operator, OperatorError, OperatorInput};
    use std::path::PathBuf;

    fn progress_cb(_: hotech_operator_sdk::ProgressEvent) {}

    /// 报告根临时目录；其父目录（%TEMP%）用于放置越界目标文件。
    struct RootEnv {
        dir: PathBuf,
    }

    impl RootEnv {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "traversal_{}_{}_{}",
                tag,
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            RootEnv { dir }
        }

        fn root(&self) -> String {
            self.dir.to_string_lossy().to_string()
        }

        /// 在报告根之外（%TEMP% 直下）造一个真实存在的文件。
        fn write_outside(&self, name: &str, content: &[u8]) {
            let outside = self
                .dir
                .parent()
                .expect("报告根必有父目录（位于临时目录下）")
                .join(name);
            std::fs::write(&outside, content).unwrap();
        }
    }

    impl Drop for RootEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn assert_escape_err(result: Result<LoadResult, OperatorError>) {
        let err = result.unwrap_err().to_string();
        assert!(err.contains("路径越界"), "必须报「路径越界」，实际: {}", err);
    }

    #[test]
    fn csv_rejects_relative_escape_to_existing_outside_file() {
        let env = RootEnv::new("csv");
        env.write_outside("outside_traversal_csv.csv", b"a,b\n1,2\n");
        let op = CsvOperator::new();
        let result = op.load(
            &OperatorInput {
                path: "../outside_traversal_csv.csv".to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert_escape_err(result);
    }

    #[test]
    fn csv_rejects_absolute_escape_to_existing_outside_file() {
        let env = RootEnv::new("csv_abs");
        env.write_outside("outside_traversal_abs.csv", b"a,b\n1,2\n");
        let outside = env
            .dir
            .parent()
            .unwrap()
            .join("outside_traversal_abs.csv")
            .to_string_lossy()
            .to_string();
        let op = CsvOperator::new();
        let result = op.load(
            &OperatorInput {
                path: outside,
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert_escape_err(result);
    }

    #[test]
    fn csv_allows_relative_and_absolute_paths_inside_root() {
        let env = RootEnv::new("csv_ok");
        std::fs::write(env.dir.join("ok.csv"), b"a,b\n1,2\n").unwrap();
        let op = CsvOperator::new();

        // 相对路径：以 report_root 为基
        let rel = op.load(
            &OperatorInput {
                path: "ok.csv".to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert!(rel.is_ok(), "根内相对路径必须可加载: {:?}", rel.err());

        // 绝对路径：位于报告根内
        let abs = env.dir.join("ok.csv").to_string_lossy().to_string();
        let absolute = op.load(
            &OperatorInput {
                path: abs,
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert!(absolute.is_ok(), "根内绝对路径必须可加载: {:?}", absolute.err());
    }

    #[test]
    fn json_rejects_relative_escape_to_existing_outside_file() {
        let env = RootEnv::new("json");
        env.write_outside("outside_traversal.json", br#"{"a":1}"#);
        let op = JsonOperator::new();
        let result = op.load(
            &OperatorInput {
                path: "../outside_traversal.json".to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert_escape_err(result);
    }

    #[test]
    fn reg_rejects_relative_escape_to_existing_outside_file() {
        let env = RootEnv::new("reg");
        env.write_outside(
            "outside_traversal.reg",
            b"Windows Registry Editor Version 5.00\n",
        );
        let op = RegOperator::new();
        let result = op.load(
            &OperatorInput {
                path: "../outside_traversal.reg".to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert_escape_err(result);
    }

    #[test]
    fn evtx_rejects_relative_escape_to_existing_outside_file() {
        let env = RootEnv::new("evtx");
        // 内容为空即可：防护先于分析结果检查
        env.write_outside("outside_traversal.evtx", b"");
        let op = EvtxOperator::new();
        let result = op.load(
            &OperatorInput {
                path: "../outside_traversal.evtx".to_string(),
                report_root: env.root(),
                encoding_override: None,
            },
            &progress_cb,
        );
        assert_escape_err(result);
    }

    #[test]
    fn resolve_within_root_rejects_escape_and_accepts_inside() {
        let env = RootEnv::new("unit");
        env.write_outside("outside_traversal_unit.txt", b"x");

        // ../ 逃逸
        let err = resolve_within_root(&env.root(), "../outside_traversal_unit.txt")
            .unwrap_err()
            .to_string();
        assert!(err.contains("路径越界"), "实际: {}", err);

        // 根内文件
        std::fs::write(env.dir.join("in.txt"), b"x").unwrap();
        let ok = resolve_within_root(&env.root(), "in.txt").expect("根内路径应通过");
        assert!(ok.ends_with("in.txt"));

        // 不存在的目标：fail-closed 也按越界拒绝
        let missing = resolve_within_root(&env.root(), "missing.txt").unwrap_err().to_string();
        assert!(missing.contains("路径越界"), "实际: {}", missing);
    }
}

/// 算子元数据 ↔ `renderers.json` 一致性门禁（2026-09-18）。
///
/// 动机：**类型的真相有 C6 门禁守着，元数据没有**——5 个算子各自持有一份 `name`/`extensions`，
/// 与前端注册表副本之间原本没有任何一致性检查。hrlog 就曾漂移过（算子 name = "安全日志"，
/// 而 `renderers.json` 的 label = "HR 日志"；其 extensions 还与 `sqlite-view` 逐字相同）。
///
/// 方向是**单向**的：每个算子必须有对应的 `renderers.json` 行，且 `name`/`extensions` 一致；
/// 反向不要求——`folder-view` / `copy-view` / `sqlite-view` / `file-tree-view` 都没有算子。
#[cfg(test)]
mod metadata_sync_tests {
    use super::*;
    use hotech_operator_sdk::Operator;

    fn renderers_json() -> Vec<serde_json::Value> {
        // CARGO_MANIFEST_DIR = apps/gui/src-tauri → 上一级才是 apps/gui，再进 src/renderers/
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/renderers/renderers.json");
        let src = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("读取 {path} 失败: {e}"));
        serde_json::from_str(&src).unwrap_or_else(|e| panic!("解析 {path} 失败: {e}"))
    }

    #[test]
    fn operator_metadata_matches_renderers_json() {
        let metas = renderers_json();
        let ops = system_operators();

        for op in &ops {
            let row = metas.iter().find(|m| m["render"].as_str() == Some(op.id())).unwrap_or_else(|| {
                panic!(
                    "renderers.json 缺少 render={} 的行——算子存在但渲染器注册表不认识它",
                    op.id()
                )
            });

            assert_eq!(
                row["label"].as_str(),
                Some(op.name()),
                "算子 {} 的 name 与 renderers.json 的 label 不一致",
                op.id()
            );

            let mut want: Vec<&str> = op.extensions().to_vec();
            want.sort_unstable();
            let mut got: Vec<&str> = row["extensions"]
                .as_array()
                .unwrap_or_else(|| panic!("renderers.json 的 render={} 行缺 extensions 数组", op.id()))
                .iter()
                .map(|v| v.as_str().expect("extensions 元素必须是字符串"))
                .collect();
            got.sort_unstable();
            assert_eq!(got, want, "算子 {} 的 extensions 与 renderers.json 不一致", op.id());
        }
    }

    /// 系统算子清单（与 `lib.rs` 的注册顺序一致）。
    fn system_operators() -> Vec<Box<dyn Operator>> {
        vec![
            Box::new(CsvOperator::new()),
            Box::new(JsonOperator::new()),
            Box::new(TextOperator::new()),
            Box::new(RegOperator::new()),
            Box::new(EvtxOperator::new()),
        ]
    }

    /// 路由不变量：**没有任何系统算子按扩展名认领 db/sqlite/sqlite3**。
    ///
    /// `.db` 在本仓有三种语义（通用多表库 / EVTX 分析库 / EVTX 消息库），靠**入口**区分。
    /// 若某个算子认领了这些扩展名，`operator_load_file` 的 `find_by_extension` 会静默遮蔽
    /// `sqlite-view` 的路径，使"到底谁处理 .db"取决于扩展名与注册顺序——hrlog 下线前正是如此。
    #[test]
    fn no_operator_claims_sqlite_extensions() {
        let banned = ["db", "sqlite", "sqlite3"];
        for op in system_operators() {
            for ext in op.extensions() {
                assert!(
                    !banned.contains(&ext.to_lowercase().as_str()),
                    "算子 {} 认领了 .{} —— db/sqlite/sqlite3 在本仓按入口分派，不允许算子按扩展名认领（见 operator_manager.rs 与 docs/constraints.md 的路由不变量）",
                    op.id(),
                    ext
                );
            }
        }
    }

    /// 与上一条配套的**可观测断言**：注册表按扩展名查 db/sqlite/sqlite3 必须为空，
    /// 而带 `evtx-analysis` 提示必须能路由到 evtx-view。
    #[test]
    fn sqlite_extensions_are_not_resolvable_by_extension_only() {
        let registry = hotech_operator_sdk::OperatorRegistry::new()
            .register(CsvOperator::new())
            .register(JsonOperator::new())
            .register(TextOperator::new())
            .register(RegOperator::new())
            .register(EvtxOperator::new());
        for ext in ["db", "sqlite", "sqlite3"] {
            assert!(
                registry.find_by_extension(ext).is_none(),
                ".{ext} 不应能仅凭扩展名路由——那会遮蔽 sqlite_view 的入口"
            );
        }
        assert_eq!(
            registry.find_by_id("evtx-view").map(|op| op.id().to_string()),
            Some("evtx-view".to_string()),
            "module=\"evtx-analysis\" 的提示必须能命中 evtx-view"
        );
    }
}

