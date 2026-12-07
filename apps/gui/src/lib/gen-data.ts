// ── 压测数据生成器（纯 TS，零依赖）──
// 设计意图：把"压测数据"从缺失的本地文件/脚本变成可入库、可版本化的正式基础件。
// 三处共用同一来源：
//   L1 E2E    → 内存生成，注入 tauri-mock               (import { generateCsvRows, ... })
//   手动模式  → CLI 写 public/test-data/                 (scripts/gen-data/write-fixtures.ts)
//   vitest    → 冒烟测试直接构造                           (import { generateCsvRows, ... })
//
// 用种子 LCG 保证输出确定：同一参数两次生成内容完全一致（压测基线可复现）。

// ── 种子随机（mulberry32）──

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── CSV ──

export interface GenCsvData {
  headers: string[];
  rows: string[][];
}

const CSV_LEVELS = ["INFO", "WARN", "ERROR", "DEBUG"];
const CSV_SOURCES = [
  "postgres.exe",
  "csrss.exe",
  "svchost.exe",
  "WmiPrvSE.exe",
  "SearchFilterHost.exe",
  "lsass.exe",
  "sqlservr.exe",
  "w3wp.exe",
  "conhost.exe",
];

const CSV_MESSAGE_WORDS = [
  "连接", "查询", "启动", "终止", "写入", "读取", "同步", "恢复",
  "分析会话", "超时", "重试", "失败", "成功", "拒绝", "审计", "采样",
];

/** 生成 rowCount 行可压测 CSV（确定性内容）。 */
export function generateCsvRows(rowCount: number): GenCsvData {
  const headers = ["id", "timestamp", "level", "source", "message"];
  const rand = mulberry32(0xc5c0);
  const rows: string[][] = [];

  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  for (let i = 0; i < rowCount; i++) {
    const ts = new Date(base + i * 137).toISOString();
    const level = CSV_LEVELS[Math.floor(rand() * CSV_LEVELS.length)];
    const source = CSV_SOURCES[Math.floor(rand() * CSV_SOURCES.length)];
    const w1 = CSV_MESSAGE_WORDS[Math.floor(rand() * CSV_MESSAGE_WORDS.length)];
    const w2 = CSV_MESSAGE_WORDS[Math.floor(rand() * CSV_MESSAGE_WORDS.length)];
    const message = `${w1} ${w2} #${i}`;
    rows.push([String(i), ts, level, source, message]);
  }
  return { headers, rows };
}

/** CSV 数据 → 文本，供落盘 / 注入。 */
export function csvToText(data: GenCsvData): string {
  const lines = [data.headers.join(",")];
  for (const row of data.rows) lines.push(row.join(","));
  return lines.join("\n");
}

// ── 文本 ──

const TEXT_SOURCES = ["system", "driver", "service", "event", "net"];

/** 生成 lineCount 行日志文本（确定性内容）。 */
export function generateTextLines(lineCount: number): string[] {
  const rand = mulberry32(0x7e71);
  const lines: string[] = [];
  const base = Date.UTC(2026, 0, 1, 8, 0, 0);
  for (let i = 0; i < lineCount; i++) {
    const ts = new Date(base + i * 977).toISOString().replace("T", " ").replace("Z", "");
    const src = TEXT_SOURCES[Math.floor(rand() * TEXT_SOURCES.length)];
    const level = CSV_LEVELS[Math.floor(rand() * CSV_LEVELS.length)];
    lines.push(`${ts} [${level}] ${src}: 第 ${i} 条事件记录 payload=0x${String(i % 0xffff).padStart(4, "0")}`);
  }
  return lines;
}

// ── 备份树（BackupFileNode 结构，与 folder-view 契约一致）──

export interface GenBackupNode {
  metadata: {
    type: "folder" | "file";
    path: string;
    file_size?: string;
    time?: string;
  };
  children: GenBackupNode[];
}

const FILE_TYPES: [string, string][] = [
  ["config.ini", "1.2 KB"],
  ["registry.pol", "24.0 KB"],
  ["runtime.log", "96 KB"],
  ["cache.dat", "512 KB"],
  ["manifest.json", "8.1 KB"],
  ["key.dat", "256 B"],
];

/** 生成一份确定性备份树（少量目录 + 数百文件），供 folder-view / 树工具压测。 */
export function generateBackupTree(): GenBackupNode {
  const rand = mulberry32(0x5eed);
  const base = "2026-01-02 03:04:05";

  const makeFile = (path: string, idx: number): GenBackupNode => {
    const [name, size] = FILE_TYPES[idx % FILE_TYPES.length];
    return {
      metadata: { type: "file", path: `${path}\\${idx}_${name}`, file_size: size, time: base },
      children: [],
    };
  };

  const mkdir = (path: string, depth: number): GenBackupNode => {
    const children: GenBackupNode[] = [];
    const fileCount = 20 + Math.floor(rand() * 40);
    for (let f = 0; f < fileCount; f++) {
      children.push(makeFile(path, f));
    }
    if (depth > 0) {
      for (let d = 0; d < 3; d++) {
        children.push(mkdir(`${path}\\sub${d}`, depth - 1));
      }
    }
    return { metadata: { type: "folder", path, time: base }, children };
  };

  return {
    metadata: { type: "folder", path: "C:\\backup\\host_20260101", time: base },
    children: [
      mkdir("C:\\backup\\host_20260101\\System", 1),
      mkdir("C:\\backup\\host_20260101\\Users\\admin", 1),
      mkdir("C:\\backup\\host_20260101\\ProgramData", 1),
      mkdir("C:\\backup\\host_20260101\\Network", 0),
    ],
  };
}