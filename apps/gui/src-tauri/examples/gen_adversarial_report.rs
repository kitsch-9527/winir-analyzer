//! Stage-09 苛性证据包生成器。
//!
//! 运行：`cargo run --example gen_adversarial_report`（在 apps/gui/src-tauri 下）
//! 产出：tests/fixtures/report/adversarial-report.zip（幂等，覆盖重建）
//!
//! 内容 = 4 个正常成员（csv/text/json/reg）+ 3 个故障条目（ghost 缺文件 /
//! weird.dat 未知算子 / ../escape.csv 路径穿越）。manifest 声明全部 7 条。
//!（2026-09-18：hrlog 成员随 hrlog 功能下线一并移除。）

use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const NORMAL_REG: &str = r#"Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\AdversarialFixture]
"Version"="1.0.0"

[HKEY_CURRENT_USER\Software\AdversarialFixture\SubKey1]
"Enabled"=dword:00000001
"#;

fn add(zip: &mut ZipWriter<File>, name: &str, content: &[u8]) {
    zip.start_file(name, SimpleFileOptions::default()).expect("start_file");
    zip.write_all(content).expect("write member");
}

fn main() {
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let repo = Path::new(manifest_dir)
        .ancestors()
        .nth(3)
        .expect("manifest ancestors")
        .to_path_buf();
    let out_path = repo.join("tests/fixtures/report/adversarial-report.zip");
    std::fs::create_dir_all(out_path.parent().unwrap()).expect("create dir");

    let manifest = r#"{
        "config_name": "adversarial-e2e",
        "time": "2026-01-01T00:00:00Z",
        "total_seconds": 1.0,
        "error": null,
        "summary": { "total": 7, "passed": 4, "failed": 3, "skipped": 0 },
        "variables": {},
        "sources": [
            { "path": "data/members.csv", "module": "csv", "label": "成员表", "render": "csv-table", "badge": 2, "duration": 0.1, "summary": null, "error": null },
            { "path": "logs/notes.txt", "module": "text", "label": "日志", "render": "text-view", "badge": 0, "duration": 0.1, "summary": null, "error": null },
            { "path": "meta/meta.json", "module": "json", "label": "元数据", "render": "json-table", "badge": 1, "duration": 0.1, "summary": null, "error": null },
            { "path": "config/normal.reg", "module": "reg", "label": "注册表", "render": "reg-view", "badge": 2, "duration": 0.1, "summary": null, "error": null },
            { "path": "data/ghost.csv", "module": "csv", "label": "幽灵成员", "render": "csv-table", "badge": 0, "duration": 0.0, "summary": null, "error": null },
            { "path": "data/weird.dat", "module": "nosuchop", "label": "未知算子", "render": "unknown", "badge": 0, "duration": 0.0, "summary": null, "error": null },
            { "path": "../escape.csv", "module": "csv", "label": "穿越条目", "render": "csv-table", "badge": 0, "duration": 0.0, "summary": null, "error": null }
        ]
    }"#;

    let file = std::fs::File::create(&out_path).expect("create zip file");
    let mut zip = ZipWriter::new(file);
    add(&mut zip, "report.json", manifest.as_bytes());
    add(&mut zip, "data/members.csv", b"id,name,pass\n1,alpha,yes\n2,beta,yes\n");
    add(&mut zip, "logs/notes.txt", b"first line\nsecond line with content\n");
    add(&mut zip, "meta/meta.json", br#"{"env":"adversarial","nested":{"ok":true},"items":[1,2,3]}"#);
    add(&mut zip, "config/normal.reg", NORMAL_REG.as_bytes());

    // 故障成员（ghost.csv / weird.dat / ../escape.csv）故意**不写入** zip——
    // 它们只存在于 manifest 声明中。weird.dat 的文件同样缺失（路由错误先于文件错误触发）。
    zip.finish().expect("finish zip");
    println!("wrote {}", out_path.display());
}
