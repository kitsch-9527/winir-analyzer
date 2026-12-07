//! process-view 取数 —— G3 编排层（folder 单元 → `ProcessEvidence` VM）。
//!
//! 分层职责：
//! - 解析（CSV/JSON → 结构）在 `domain::process_evidence`（纯函数，C1/C7）；
//! - **本模块只做 IO 与组装**（读包内成员），并暴露 Tauri 命令给前端；
//! - 前端不直接 invoke（C4）：渲染器经 `~/pipelines/process.ts` 调本命令。
//!
//! C2（Store 归属）：本命令**无状态**——不缓存会话、不持有句柄，每次按需读盘。
//! process-view 的数据量是「清单几百行 + 详情几十份小 JSON」，读盘成本远低于
//! 维护一份会话级缓存的一致性成本（与 evtx/sqlite 那些需要长驻句柄的算子不同）。

use crate::domain::process_evidence::{self, ProcessEvidence};
use std::path::{Path, PathBuf};

/// 读进程清单 + 逐份详情，组装主从联动单元。
///
/// 参数（都由采集端在 `report.json` 的 folder 源 `files[]` 里声明，前端照抄）：
/// - `report_root`：包根（绝对路径）；
/// - `processes_path`：清单成员相对路径（`None`/空 = 该包无清单，仍返回详情）；
/// - `detail_paths`：详情成员相对路径列表（`proc_detail/<pid>.json`）。
///
/// **失败策略**：单份详情读失败 → **跳过并继续**（不整体失败）——「一份详情读不出来」
/// 不该让整个进程视图打不开。缺多少由 `detail_members`（声明数）与 `detail_loaded`
/// （实读数）的差值显形，前端在详情面板顶部标注，**不静默**。
#[tauri::command]
pub fn load_process_evidence(
    report_root: String,
    processes_path: Option<String>,
    detail_paths: Vec<String>,
) -> Result<ProcessEvidence, String> {
    let root = PathBuf::from(&report_root);
    if !root.is_dir() {
        return Err(format!("报告根不存在或不是目录: {report_root}"));
    }

    let list_bytes = match processes_path.as_deref() {
        Some(rel) if !rel.is_empty() => Some(read_member(&root, rel)?),
        _ => None,
    };

    // 只认 proc_detail/<pid>.json 形态（域层判据单源）——认不出的路径不是详情成员，
    // 既不计入声明数也不读盘。
    let recognized: Vec<(&String, u32)> = detail_paths
        .iter()
        .filter_map(|rel| process_evidence::detail_pid(rel).map(|pid| (rel, pid)))
        .collect();

    let mut details: Vec<(u32, Vec<u8>)> = Vec::new();
    for (rel, pid) in &recognized {
        if let Ok(bytes) = read_member(&root, rel) {
            details.push((*pid, bytes));
        }
        // 读失败：跳过（detail_loaded < detail_members 会显形）
    }
    let borrowed: Vec<(u32, &[u8])> = details.iter().map(|(p, b)| (*p, b.as_slice())).collect();

    process_evidence::build_evidence(list_bytes.as_deref(), &borrowed, recognized.len())
}

/// 读包内成员：相对路径按包路径规则（`/` 分隔）拼到根下，并拒穿越/绝对路径。
fn read_member(root: &Path, rel: &str) -> Result<Vec<u8>, String> {
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('\\') {
        return Err(format!("成员路径非法（绝对路径/空）: {rel:?}"));
    }
    let norm = rel.replace('\\', "/");
    if norm.split('/').any(|seg| seg == "..") {
        return Err(format!("成员路径含 .. 穿越: {rel}"));
    }
    let full = root.join(&norm);
    std::fs::read(&full).map_err(|e| format!("读取成员失败 {}: {e}", full.display()))
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(tag: &str) -> Self {
            let d = std::env::temp_dir().join(format!(
                "rv_proc_ev_{tag}_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(d.join("proc_detail")).unwrap();
            Tmp(d)
        }
        fn write(&self, rel: &str, body: &str) {
            let p = self.0.join(rel.replace('\\', "/"));
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, body).unwrap();
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const LIST: &str = "name,pid,ppid,path,command_line,is_detail,is_dump\n\
notepad.exe,4248,1200,C:\\Windows\\notepad.exe,\"a, b\",true,false\n";

    #[test]
    fn loads_list_and_details() {
        let t = Tmp::new("ok");
        t.write("pack/processes.csv", LIST);
        t.write("pack/proc_detail/4248.json", r#"{"pid":4248,"name":"notepad.exe"}"#);
        let ev = load_process_evidence(
            t.0.to_string_lossy().into_owned(),
            Some("pack/processes.csv".into()),
            vec!["pack/proc_detail/4248.json".into()],
        )
        .unwrap();
        assert_eq!(ev.processes.len(), 1);
        assert_eq!(ev.processes[0].command_line, "a, b");
        assert_eq!(ev.detail_members, 1);
        assert_eq!(ev.detail_loaded, 1);
        assert_eq!(ev.details[&4248]["name"], "notepad.exe");
    }

    #[test]
    fn missing_detail_is_visible_not_fatal() {
        let t = Tmp::new("miss");
        t.write("pack/processes.csv", LIST);
        t.write("pack/proc_detail/4248.json", r#"{"pid":4248}"#);
        // 声明两份，只写一份 → 应成功返回，且 detail_loaded < detail_members 显形
        let ev = load_process_evidence(
            t.0.to_string_lossy().into_owned(),
            Some("pack/processes.csv".into()),
            vec![
                "pack/proc_detail/4248.json".into(),
                "pack/proc_detail/9999.json".into(),
            ],
        )
        .unwrap();
        assert_eq!(ev.detail_members, 2);
        assert_eq!(ev.detail_loaded, 1);
    }

    #[test]
    fn non_detail_paths_are_not_counted() {
        let t = Tmp::new("other");
        let ev = load_process_evidence(
            t.0.to_string_lossy().into_owned(),
            None,
            vec!["pack/proc_modules/4248.json".into(), "pack/processes.csv".into()],
        )
        .unwrap();
        assert_eq!(ev.detail_members, 0);
        assert!(ev.processes.is_empty());
    }

    #[test]
    fn rejects_traversal_and_missing_root() {
        let t = Tmp::new("trav");
        let e = load_process_evidence(
            t.0.to_string_lossy().into_owned(),
            Some("../../etc/passwd".into()),
            vec![],
        )
        .unwrap_err();
        assert!(e.contains("穿越"), "{e}");
        let e2 = load_process_evidence("Z:\\nope_xyzzy".into(), None, vec![]).unwrap_err();
        assert!(e2.contains("报告根不存在"), "{e2}");
    }
}
