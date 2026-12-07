//! Stage-09 总体集成验收：苛性证据包（zip → manifest 路由 → 算子 session → 查询）。
//!
//! 运行：`cargo test --lib integration_adversarial`（随常规测试自动触发）
//! 消费 `tests/fixtures/report/adversarial-expectations.json` 做**数据驱动**断言：
//! 改 json 即改断言。zip 由 `cargo run --example gen_adversarial_report` 生成（幂等）。
//!
//! 已知限制按现状断言（计划 §8）：会话只增不减、临时目录靠 Drop 清理——均不修复。

#[cfg(test)]
mod integration_adversarial {
    use crate::application::operators::{
        CsvOperator, EvtxOperator, JsonOperator, RegOperator, TextOperator,
    };
    use crate::application::{archive_service, manifest_service};
    use hotech_operator_sdk::{Operator, OperatorInput, OperatorRegistry, QueryParams};
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    fn progress_cb(_: hotech_operator_sdk::ProgressEvent) {}

    fn repo_root() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .expect("manifest ancestors")
            .to_path_buf()
    }

    fn system_registry() -> OperatorRegistry {
        // 与 lib.rs 相同的注册顺序
        OperatorRegistry::new()
            .register(CsvOperator::new())
            .register(JsonOperator::new())
            .register(TextOperator::new())
            .register(RegOperator::new())
            .register(EvtxOperator::new())
    }

    /// operator_manager 的路由规则复刻：歧义扩展按 module 提示，其余按扩展名。
    fn route(registry: &OperatorRegistry, path: &str, module: &str) -> Option<Arc<dyn Operator>> {
        let ext = Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        match ext.as_str() {
            "db" | "sqlite" | "sqlite3" => match module {
                "evtx" => registry.find_by_id("evtx-view"),
                _ => registry.find_by_extension(&ext),
            },
            _ => registry.find_by_extension(&ext),
        }
    }

    fn load_expectations() -> (String, HashMap<String, String>) {
        let path = repo_root().join("tests/fixtures/report/adversarial-expectations.json");
        let raw = std::fs::read_to_string(&path).expect("expectations.json exists");
        let v: serde_json::Value = serde_json::from_str(&raw).expect("expectations parse");
        let package = v["_package"].as_str().expect("_package").to_string();
        let mut map = HashMap::new();
        for (k, val) in v["sources"].as_object().expect("sources") {
            map.insert(k.clone(), val.as_str().expect("string outcome").to_string());
        }
        (package, map)
    }

    /// 单成员结局分类：ok / member-error（路由或加载/查询失败）。
    fn classify(registry: &OperatorRegistry, root: &str, path: &str, module: &str) -> String {
        let Some(op) = route(registry, path, module) else {
            return "member-error".into();
        };
        let input = OperatorInput {
            path: Path::new(root).join(path).to_string_lossy().to_string(),
            report_root: root.to_string(),
            encoding_override: None,
        };
        let load = match op.load(&input, &progress_cb) {
            Ok(l) => l,
            Err(_) => return "member-error".into(),
        };
        // 能分页查询的算子再做一次查询烟测；text/reg 的 query 未实现或为树形，跳过
        if matches!(op.id(), "csv-table" | "json-table") {
            if op.query(&load.session_id, &QueryParams {
                offset: 0, limit: 10, sort: None, filter: None, search: None,
            })
            .is_err()
            {
                return "member-error".into();
            }
        }
        "ok".into()
    }

    #[test]
    fn adversarial_package_outcomes_match_expectations() {
        let repo = repo_root();
        let zip = repo.join("tests/fixtures/report/adversarial-report.zip");
        assert!(zip.exists(), "zip missing: run `cargo run --example gen_adversarial_report`");

        // ── 整包层 ──
        let root = archive_service::load_archive(&zip.to_string_lossy().to_string())
            .expect("faulty members must not fail the whole package");
        let report = manifest_service::get_report(&root).expect("manifest must parse");

        let (package_expect, expected) = load_expectations();
        assert_eq!(package_expect, "ok", "package outcome");
        // 声明条数必须与期望表一一对应（不写死数字：两侧同源于生成器的 manifest）。
        // 2026-09-18：hrlog 成员下线使 8 → 7，写死的那个 8 正是被这条断言抓住的。
        assert_eq!(
            report.sources.len(),
            expected.len(),
            "declared sources must match the expectation table"
        );

        // ── 成员层（数据驱动） ──
        let registry = system_registry();
        let mut failures: Vec<String> = Vec::new();
        for source in &report.sources {
            let actual = classify(&registry, &root, &source.path, &source.module);
            let want = expected
                .get(&source.path)
                .cloned()
                .unwrap_or_else(|| "<missing-expectation>".into());
            if actual != want {
                failures.push(format!("{}: actual={} want={}", source.path, actual, want));
            }
        }
        assert!(failures.is_empty(), "outcome mismatches: {failures:?}");
    }

    #[test]
    fn adversarial_ok_members_session_idempotent() {
        let repo = repo_root();
        let zip = repo.join("tests/fixtures/report/adversarial-report.zip");
        let root = archive_service::load_archive(&zip.to_string_lossy().to_string()).unwrap();
        let registry = system_registry();

        for source in [
            ("data/members.csv", "csv"),
            ("logs/notes.txt", "text"),
            ("meta/meta.json", "json"),
            ("config/normal.reg", "reg"),
        ] {
            let op = route(&registry, source.0, source.1).expect("ok member routes");
            let input = OperatorInput {
                path: Path::new(&root).join(source.0).to_string_lossy().to_string(),
                report_root: root.clone(),
                encoding_override: None,
            };
            let r1 = op.load(&input, &progress_cb).unwrap();
            let r2 = op.load(&input, &progress_cb).unwrap();
            assert_eq!(r1.session_id, r2.session_id, "{}: same key must reuse session", source.0);
        }
    }

    /// 四个正常成员并发加载：全部完成、会话互不重复。
    /// 注：计划指定 tokio::spawn；此处用 std::thread 等价验证（avoid 依赖 tauri runtime），
    /// Windows 文件锁场景下若不稳定可降级为顺序加载（见 stage-09 受阻协议）。
    #[test]
    fn adversarial_concurrent_member_loads() {
        let repo = repo_root();
        let zip = repo.join("tests/fixtures/report/adversarial-report.zip");
        let root = Arc::new(
            archive_service::load_archive(&zip.to_string_lossy().to_string()).unwrap(),
        );
        let registry = Arc::new(system_registry());

        let members: Vec<(&str, &str)> = vec![
            ("data/members.csv", "csv"),
            ("logs/notes.txt", "text"),
            ("meta/meta.json", "json"),
            ("config/normal.reg", "reg"),
        ];

        let sessions: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let mut handles = Vec::new();
        for (path, module) in members {
            let root = root.clone();
            let registry = registry.clone();
            let sessions = sessions.clone();
            handles.push(std::thread::spawn(move || {
                let op = route(&registry, path, module).expect("route");
                let root_str = root.as_str();
                let input = OperatorInput {
                    path: Path::new(&root_str).join(path).to_string_lossy().to_string(),
                    report_root: root_str.to_string(),
                    encoding_override: None,
                };
                let load = op.load(&input, &progress_cb).expect("concurrent load ok");
                crate::application::lock::lock_expect(&sessions, "测试内的会话 id 收集表").push(load.session_id);
            }));
        }
        for h in handles {
            h.join().expect("worker thread must not panic");
        }

        let ids = crate::application::lock::lock_expect(&sessions, "测试内的会话 id 收集表").clone();
        assert_eq!(ids.len(), 4, "all four concurrent loads completed");
        let unique: std::collections::HashSet<&String> = ids.iter().collect();
        assert_eq!(unique.len(), 4, "session ids must be unique across members");
    }
}
