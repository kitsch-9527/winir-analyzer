//! Stage-07：SDK 契约的算子矩阵 + 证据包端到端（zip → manifest 路由 → 算子 → 查询）。
//!
//! 运行：`cargo test --lib sdk_contract`（随常规测试自动触发）
//! 端到端使用 zip crate 在测试内合成 3 成员证据包（csv + text + json），
//! 走 load_archive → get_report → registry 路由 → operator.load/query 全链。

#[cfg(test)]
mod sdk_contract_e2e {
    use crate::application::operators::{
        CsvOperator, EvtxOperator, JsonOperator, RegOperator, TextOperator,
    };
    use crate::application::{archive_service, manifest_service};
    use hotech_operator_sdk::{Operator, OperatorInput, QueryParams, TreeAction};
    use std::io::Write;
    use std::path::Path;

    fn progress_cb(_: hotech_operator_sdk::ProgressEvent) {}

    /// 契约矩阵：五个系统算子的元数据不变量 + 未知会话查询必须报错（不 panic）。
    #[test]
    fn operator_trait_matrix_metadata_and_session_errors() {
        let ops: Vec<Box<dyn Operator>> = vec![
            Box::new(CsvOperator::new()),
            Box::new(JsonOperator::new()),
            Box::new(TextOperator::new()),
            Box::new(RegOperator::new()),
            Box::new(EvtxOperator::new()),
        ];
        for op in &ops {
            assert!(!op.id().is_empty(), "{}: id non-empty", op.id());
            assert!(!op.name().is_empty(), "{}: name non-empty", op.id());
            assert!(!op.extensions().is_empty(), "{}: extensions non-empty", op.id());
            assert!(!op.render_type().is_empty(), "{}: render_type non-empty", op.id());

            // 未知会话查询：必须返回错误（不 panic）。evtx 的 query 未实现返回 Internal，同为 Err。
            let r = op.query(
                "no-such-session",
                &QueryParams { offset: 0, limit: 10, sort: None, filter: None, search: None },
            );
            assert!(r.is_err(), "{}: unknown session must error", op.id());

            // 树查询：未知会话（支持者）报错 / 不支持者（默认实现）返回 None——均不得 panic。
            let t = op.tree_query(
                "no-such-session",
                &TreeAction::Resolve { node_path: String::new() },
            );
            let _ = t.unwrap_or_else(|_| None);
        }
    }

    /// 注册表路由冒烟：扩展名 → 系统算子（与 lib.rs 的注册顺序一致：csv 优先于 text 认领 .csv）。
    #[test]
    fn registry_routes_system_extensions() {
        let registry = hotech_operator_sdk::OperatorRegistry::new()
            .register(CsvOperator::new())
            .register(JsonOperator::new())
            .register(TextOperator::new())
            .register(RegOperator::new())
            .register(EvtxOperator::new());
        assert_eq!(registry.find_by_extension("csv").unwrap().id(), "csv-table");
        assert_eq!(registry.find_by_extension("json").unwrap().id(), "json-table");
        assert_eq!(registry.find_by_extension("txt").unwrap().id(), "text-view");
        assert_eq!(registry.find_by_extension("reg").unwrap().id(), "reg-view");
    }

    /// 证据包端到端：合成 zip（csv + text + json 三成员）→ load_archive → get_report →
    /// 按扩展名路由算子 → load → query。断言三成员加载成功且行数 > 0（text 为行数 ≥ 0）。
    #[test]
    fn evidence_package_end_to_end() {
        use std::fs::File;
        use zip::write::SimpleFileOptions;
        use zip::ZipWriter;

        let dir = std::env::temp_dir().join(format!(
            "sdk_e2e_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("evidence.zip");

        let manifest = r#"{
            "config_name": "sdk-e2e",
            "time": "2026-01-01T00:00:00Z",
            "total_seconds": 1.0,
            "error": null,
            "summary": { "total": 3, "passed": 3, "failed": 0, "skipped": 0 },
            "variables": {},
            "sources": [
                { "path": "data/members.csv", "module": "csv", "label": "成员表", "render": "csv-table", "badge": 2, "duration": 0.5, "summary": null, "error": null },
                { "path": "logs/notes.txt", "module": "text", "label": "日志", "render": "text-view", "badge": 0, "duration": 0.1, "summary": null, "error": null },
                { "path": "meta/meta.json", "module": "json", "label": "元数据", "render": "json-table", "badge": 1, "duration": 0.2, "summary": null, "error": null }
            ]
        }"#;

        let file = File::create(&zip_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let add = |zip: &mut ZipWriter<File>, name: &str, content: &[u8]| {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(content).unwrap();
        };
        add(&mut zip, "report.json", manifest.as_bytes());
        add(&mut zip, "data/members.csv", b"id,name,pass\n1,alpha,yes\n2,beta,yes\n".as_slice());
        add(&mut zip, "logs/notes.txt", b"first line\nsecond line with content\n".as_slice());
        add(&mut zip, "meta/meta.json", br#"{"env":"e2e","nested":{"ok":true},"items":[1,2,3]}"#);
        zip.finish().unwrap();

        // 1) 解压 + 定位报告根
        let report_root = archive_service::load_archive(&zip_path.to_string_lossy().to_string())
            .expect("archive must load");
        let root = Path::new(&report_root).to_path_buf();

        // 2) manifest 读取（路由依据）
        let report = manifest_service::get_report(&report_root).expect("manifest must parse");
        assert_eq!(report.sources.len(), 3, "three members in manifest");

        // 3) 路由 + 加载 + 查询
        let registry = hotech_operator_sdk::OperatorRegistry::new()
            .register(CsvOperator::new())
            .register(JsonOperator::new())
            .register(TextOperator::new());

        let mut loaded_ok = 0;
        for source in &report.sources {
            let ext = Path::new(&source.path)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let op = registry
                .find_by_extension(&ext)
                .unwrap_or_else(|| panic!("no operator for extension {}", ext));
            let input = OperatorInput {
                path: root.join(&source.path).to_string_lossy().to_string(),
                report_root: report_root.clone(),
                encoding_override: None,
            };
            let load = op.load(&input, &progress_cb).expect("member load");
            if ext == "txt" {
                // text-view 的 total_records 是估算值，仅断言加载成功
                let _ = load.total_records;
            } else {
                let qr = op
                    .query(
                        &load.session_id,
                        &QueryParams { offset: 0, limit: 100, sort: None, filter: None, search: None },
                    )
                    .expect("member query");
                assert!(qr.total > 0, "{} must have rows", source.path);
            }
            loaded_ok += 1;
        }
        assert_eq!(loaded_ok, 3, "all three members routed and loaded");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
