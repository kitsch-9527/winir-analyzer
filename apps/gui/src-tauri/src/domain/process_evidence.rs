//! process-evidence-v1 解析 —— **纯函数，无 IO**（C1/C7：domain 不碰文件系统）。
//!
//! 契约来源（CLI 仓）：`docs/process-evidence-design.md` + 数据 schema 册
//! `process-list-v1.schema.json` / `process-detail-v1.schema.json`。
//!
//! **关联协议**：pid 是唯一关联键，路径约定即索引——清单行 pid = P → 详情在
//! `proc_detail/P.json`。查看器按此约定自动主从联动，不需要额外索引文件。
//!
//! 本模块只做「字节/文件名 → 结构化行」的变换；读文件在 `application` 层（G3）。
//! 元素形状（单条 thread/handle…）**由 CLI 的 ps builtin 拥有**，此处不锁——
//! 详情原样透传为 `serde_json::Value`（tolerant reader，对齐 schema 的
//! 「只锁顶层键与数组存在性」纪律）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

/// 进程清单一行（process-list-v1 的 GUI 投影：只取渲染要用的列）。
///
/// 采集端 MUST 全列产出（禁投影）；GUI 侧按需取列是**消费端**的自由，
/// 不构成对契约的弱化——列册的完整性由 CLI 侧 intercheck 把关。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcessRow {
    pub pid: u32,
    pub name: String,
    pub ppid: u32,
    pub path: String,
    pub command_line: String,
    /// 采集端声明该 pid 有详情（process-list-v1 的 `is_detail` 列）——
    /// 查看器无需探测文件存在性即可主从联动。
    pub is_detail: bool,
    /// 该 pid 有转储（`proc_dump/P.dmp`）。
    pub is_dump: bool,
}

/// 主从联动单元：清单 + 按 pid 挂载的详情。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcessEvidence {
    /// 清单行（按 pid 升序——与 `process-list-v1` 的稳定顺序一致）。
    pub processes: Vec<ProcessRow>,
    /// pid → 详情 JSON（原样透传；元素形状由 ps builtin 拥有）。
    #[ts(type = "Record<number, Record<string, unknown>>")]
    pub details: BTreeMap<u32, serde_json::Value>,
    /// 采集端声明的详情成员数（folder 源 files[] 里 `proc_detail/*.json` 的条数）。
    pub detail_members: usize,
    /// 实际读到的详情数——`< detail_members` 说明有成员缺失，
    /// **必须显形**（GUI 在详情面板顶部标注），不得静默当作「无详情」。
    pub detail_loaded: usize,
}

/// 清单文件名（folder 源成员里认领「进程清单」的判据）。
pub const PROCESS_LIST_NAME: &str = "processes.csv";

/// 详情目录前缀（`proc_detail/<pid>.json`）。
pub const DETAIL_DIR: &str = "proc_detail";

/// 该成员路径是否是进程清单（按 basename 认领，容忍 `pack/processes.csv` 这类前缀）。
pub fn is_process_list(rel_path: &str) -> bool {
    basename(rel_path) == PROCESS_LIST_NAME
}

/// 从详情成员路径解出 pid：`.../proc_detail/4248.json` → `Some(4248)`。
///
/// 只认「父目录名为 `proc_detail`」的 `.json`——这是设计文档 §1 的路径约定，
/// 不靠猜（`proc_modules/4248.json` 也是 `<pid>.json`，但语义不同，不能混）。
pub fn detail_pid(rel_path: &str) -> Option<u32> {
    let (dir, name) = split_parent(rel_path)?;
    if basename(dir) != DETAIL_DIR {
        return None;
    }
    name.strip_suffix(".json")?.parse::<u32>().ok()
}

/// 解析 process-list-v1 CSV（UTF-8，惯例 BOM）。
///
/// **必须用真正的 CSV 解析器**：`command_line` 列几乎一定含逗号与引号，
/// 手写 split(',') 会把命令行切碎（本函数的存在理由）。
/// 缺列/类型不符 → 该行 `Err`（调用方决定是整体失败还是跳行——本函数返回首个错误）。
pub fn parse_process_list(bytes: &[u8]) -> Result<Vec<ProcessRow>, String> {
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(bytes);
    let headers = rdr.headers().map_err(|e| format!("CSV 表头解析失败: {e}"))?.clone();
    let idx = |name: &str| headers.iter().position(|h| h.trim() == name);

    let (i_pid, i_name) = (idx("pid"), idx("name"));
    if i_pid.is_none() || i_name.is_none() {
        return Err(format!(
            "process-list-v1 缺必需列（name/pid）；实得表头: {}",
            headers.iter().collect::<Vec<_>>().join(",")
        ));
    }
    let (i_ppid, i_path, i_cmd) = (idx("ppid"), idx("path"), idx("command_line"));
    let (i_det, i_dump) = (idx("is_detail"), idx("is_dump"));

    let get = |rec: &csv::StringRecord, i: Option<usize>| -> String {
        i.and_then(|n| rec.get(n)).unwrap_or("").trim().to_string()
    };
    // bool 列的宽容读法：采集端可能写 true/false、1/0、yes/no（schema 未锁字面量）。
    let truthy = |s: String| matches!(s.to_ascii_lowercase().as_str(), "true" | "1" | "yes" | "y");

    let mut out = Vec::new();
    for (n, rec) in rdr.records().enumerate() {
        let rec = rec.map_err(|e| format!("CSV 第 {} 行解析失败: {e}", n + 2))?;
        let pid_raw = get(&rec, i_pid);
        let pid = pid_raw
            .parse::<u32>()
            .map_err(|_| format!("CSV 第 {} 行 pid 非整数: {:?}", n + 2, pid_raw))?;
        out.push(ProcessRow {
            pid,
            name: get(&rec, i_name),
            ppid: get(&rec, i_ppid).parse::<u32>().unwrap_or(0),
            path: get(&rec, i_path),
            command_line: get(&rec, i_cmd),
            is_detail: truthy(get(&rec, i_det)),
            is_dump: truthy(get(&rec, i_dump)),
        });
    }
    out.sort_by_key(|r| r.pid);
    Ok(out)
}

/// 解析一份详情 JSON（原样 Value；解析失败带文件名定位）。
pub fn parse_detail(rel_path: &str, bytes: &[u8]) -> Result<serde_json::Value, String> {
    serde_json::from_slice(bytes).map_err(|e| format!("详情 JSON 解析失败 {rel_path}: {e}"))
}

/// 组装主从联动单元（纯函数：调用方先把字节读进来）。
///
/// `details` 的元素形状不校验（tolerant）：CLI 的 ps builtin 拥有形状，
/// schema 只锁顶层键与数组存在性；此处连顶层键都不锁——GUI 按需取用，
/// 缺哪个分节就少渲染哪个分节（**不崩、不静默造假数据**）。
pub fn build_evidence(
    list_bytes: Option<&[u8]>,
    detail_files: &[(u32, &[u8])],
    detail_members: usize,
) -> Result<ProcessEvidence, String> {
    let processes = match list_bytes {
        Some(b) => parse_process_list(b)?,
        None => Vec::new(),
    };
    let mut details = BTreeMap::new();
    for (pid, bytes) in detail_files {
        details.insert(*pid, parse_detail(&format!("{DETAIL_DIR}/{pid}.json"), bytes)?);
    }
    Ok(ProcessEvidence {
        processes,
        detail_loaded: details.len(),
        details,
        detail_members,
    })
}

// ── 路径小工具（正/反斜杠双兼容：包路径一律 '/'，但成员声明可能来自 Windows 采集端）──

fn basename(p: &str) -> &str {
    p.rsplit(['/', '\\']).next().unwrap_or(p)
}

fn split_parent(p: &str) -> Option<(&str, &str)> {
    let cut = p.rfind(['/', '\\'])?;
    Some((&p[..cut], &p[cut + 1..]))
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;

    const CSV: &str = "name,pid,ppid,path,command_line,session_id,user,company,description,version,is_detail,is_dump\n\
notepad.exe,4248,1200,C:\\Windows\\System32\\notepad.exe,\"\"\"C:\\Windows\\System32\\notepad.exe\"\" /f, D:\\a.txt\",1,LAB\\u,\"Microsoft Corporation\",\"Notepad\",\"10.0.19041\",true,false\n\
svchost.exe,900,700,C:\\Windows\\System32\\svchost.exe,\"svchost.exe -k netsvcs -p\",0,SYSTEM,,,\"10.0.19041\",0,1\n";

    #[test]
    fn parses_list_with_commas_in_command_line() {
        let rows = parse_process_list(CSV.as_bytes()).unwrap();
        assert_eq!(rows.len(), 2);
        // 按 pid 升序：900 在 4248 前
        assert_eq!(rows[0].pid, 900);
        assert_eq!(rows[1].pid, 4248);
        // 含逗号 + 引号的命令行必须完整保留（手写 split(',') 会切碎）
        assert!(rows[1].command_line.contains("/f, D:\\a.txt"), "{}", rows[1].command_line);
        assert_eq!(rows[1].ppid, 1200);
        // bool 列的宽容读法：true/0/1 三种写法都认
        assert!(rows[1].is_detail);
        assert!(!rows[1].is_dump);
        assert!(!rows[0].is_detail);
        assert!(rows[0].is_dump);
    }

    #[test]
    fn missing_required_columns_is_error() {
        let e = parse_process_list(b"a,b\n1,2\n").unwrap_err();
        assert!(e.contains("缺必需列"), "{e}");
    }

    #[test]
    fn detail_pid_only_accepts_proc_detail_dir() {
        assert_eq!(detail_pid("pack/proc_detail/4248.json"), Some(4248));
        assert_eq!(detail_pid("pack\\proc_detail\\4248.json"), Some(4248));
        assert_eq!(detail_pid("pack/proc_detail/notapid.json"), None);
        // proc_modules/<pid>.json 同形但语义不同——不能混
        assert_eq!(detail_pid("pack/proc_modules/4248.json"), None);
        assert_eq!(detail_pid("4248.json"), None);
    }

    #[test]
    fn process_list_recognition_is_basename_based() {
        assert!(is_process_list("pack/processes.csv"));
        assert!(is_process_list("processes.csv"));
        assert!(!is_process_list("pack/other.csv"));
    }

    #[test]
    fn build_evidence_tolerates_missing_list_and_details() {
        let ev = build_evidence(None, &[], 3).unwrap();
        assert!(ev.processes.is_empty());
        assert_eq!(ev.detail_members, 3);
        assert_eq!(ev.detail_loaded, 0); // 3 声明 / 0 实读 → GUI 显形「缺 3 份详情」
    }

    #[test]
    fn build_evidence_mounts_details_by_pid() {
        let ev = build_evidence(
            Some(CSV.as_bytes()),
            &[(4248, br#"{"pid":4248,"name":"notepad.exe","threads":[]}"#)],
            1,
        )
        .unwrap();
        assert_eq!(ev.detail_loaded, 1);
        assert_eq!(ev.details[&4248]["name"], "notepad.exe");
    }
}
