// 对拍比较器：迁移测试循环 §2 归一化规则的唯一实现
// 用法:
//   bun tools/parity/compare.mjs <old-out-dir> <new-out-dir>     # 对每对同名文件归一化后 diff
//   bun tools/parity/compare.mjs --self-test                     # 归一化器单元自测（宽恕/变异矩阵）
// 退出码: 0 = PASS；1 = FAIL；2 = 用法错误
//
// 归一化规则（docs/test-migration-plan.md §2）:
//   - CRLF/LF 统一为 LF
//   - 已知根（两个输入目录 + 仓库根）下的绝对路径 → "<ROOT>/尾部"（尾部差异仍可检出）
//   - 未知盘符绝对路径 → "<ROOT>"（含尾部整体吞掉，容忍机器间位置差异）
//   - ISO 8601 / epoch 秒(10位,15-19亿) / epoch 毫秒(13位) 时间戳 → "<TS>"
//   - UUID 形态 → "<UUID>"
//   - 合法 JSON：递归键排序后重新序列化（浮点语义统一：1.0 === 1）
//   - 非 JSON 文本不做浮点正则改写（版本号易误伤）

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

// ── allowlist（tools/parity/allowlist.toml）──
// 语义：对 file glob 匹配的文件，在比较前从**两侧**内容中删除所有匹配 pattern 的片段。
// 仅用于登记归一化规则覆盖不了、且已确认预期的差异（每条必须附 reason）。

function parseAllowlistToml(text) {
  const entries = [];
  let cur = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("#") || line === "") continue;
    if (line === "[[allow]]") {
      cur = {};
      entries.push(cur);
      continue;
    }
    const m = line.match(/^(file|pattern|reason)\s*=\s*"(.*)"\s*$/);
    if (m && cur) cur[m[1]] = m[2];
  }
  return entries.filter((e) => e.file && e.pattern); // 缺 pattern/reason 的条目不予生效
}

function globToRegex(glob) {
  const esc = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp("^" + esc + "$");
}

export function applyAllowlist(content, entries, fileName) {
  let out = content;
  for (const e of entries) {
    if (!globToRegex(e.file).test(fileName)) continue;
    let re;
    try {
      re = new RegExp(e.pattern, "g");
    } catch {
      continue; // 非法 pattern 不生效
    }
    out = out.replace(re, "");
  }
  return out;
}

export function loadAllowlist(path) {
  try {
    return parseAllowlistToml(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
}


// ── 归一化 ──

export function normalize(content, roots = []) {
  let text = String(content).replace(/\r\n?/g, "\n");

  // 已知根 → <ROOT>/tail（根内 \ 和 / 等价；根按长度降序避免前缀遮蔽）
  for (const root of [...roots].sort((a, b) => b.length - a.length)) {
    if (!root) continue;
    const esc = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\/g, "[\\\\/]")
      .replace(/\//g, "[\\\\/]");
    const re = new RegExp(esc + "((?:[\\\\/][^\\s\"',;)\\]}<>]*)?)", "gi");
    text = text.replace(re, (_m, tail) => "<ROOT>" + (tail ? tail.replace(/\\/g, "/") : ""));
  }
  // 未知盘符绝对路径整体吞掉
  text = text.replace(/[A-Za-z]:[\\/][^\s"'<>),;\]]*/g, "<ROOT>");

  // 时间戳
  text = text.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, "<TS>");
  text = text.replace(/\b1[5-9]\d{8}\b/g, "<TS>");
  text = text.replace(/\b1[5-9]\d{11}\b/g, "<TS>");

  // UUID
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<UUID>");

  // JSON：键排序 + 语义化序列化
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      text = stableStringify(JSON.parse(trimmed));
    } catch {
      /* 非法 JSON（如 broken 输入的报错输出）按原文本比较 */
    }
  }
  return text;
}

function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
}

// ── 目录对比较 ──

function listFilesDeep(dir) {
  const out = [];
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) out.push(...listFilesDeep(p).map((r) => name + "/" + r));
      else out.push(name);
    }
  } catch {
    /* 目录不存在 → 空集合，触发 only-in-one-side 报告 */
  }
  return out;
}

function findRepoRoot(...dirs) {
  for (const d of dirs) {
    let cur = resolve(d);
    while (cur !== dirname(cur)) {
      try {
        if (statSync(join(cur, ".jj")).isDirectory() || statSync(join(cur, ".git")).isDirectory()) return cur;
      } catch { /* keep walking */ }
      cur = dirname(cur);
    }
  }
  return null;
}

export function compareDirs(oldDir, newDir, allowEntries = []) {
  const repoRoot = findRepoRoot(oldDir, newDir);
  const roots = [resolve(oldDir), resolve(newDir), repoRoot].filter(Boolean);

  const oldFiles = new Set(listFilesDeep(oldDir));
  const newFiles = new Set(listFilesDeep(newDir));
  const onlyOld = [...oldFiles].filter((f) => !newFiles.has(f));
  const onlyNew = [...newFiles].filter((f) => !oldFiles.has(f));
  const diffs = [];

  for (const f of [...oldFiles].filter((x) => newFiles.has(x)).sort()) {
    let a = normalize(readFileSync(join(oldDir, f), "utf8"), roots);
    let b = normalize(readFileSync(join(newDir, f), "utf8"), roots);
    a = applyAllowlist(a, allowEntries, f);
    b = applyAllowlist(b, allowEntries, f);
    if (a !== b) diffs.push({ file: f, detail: firstDiffLines(a, b) });
  }
  return { onlyOld, onlyNew, diffs };
}

function firstDiffLines(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) return { line: i + 1, old: la[i] ?? "<missing>", new: lb[i] ?? "<missing>" };
  }
  return { line: 0, old: "", new: "" };
}

// ── 自测：宽恕场景（归一化后必须相等）+ 变异场景（归一化后必须不等）──

export function selfTest() {
  const ROOT_A = "E:/Code/rust/hotech-old/out";
  const ROOT_B = "E:/Code/rust/hotech-analyzer-gui/out";
  const UUID = "d3b07384-d9a0-4b9f-8c9d-1e2f3a4b5c6d";
  const ISO = "2026-09-08T12:34:56.789Z";

  const raw = (root) => JSON.stringify({
    session_id: UUID,
    imported_at: ISO,
    epoch_hint: 1788800000,
    source_path: root + "/data/old-input.csv",
    rows: 3,
    ratio: 1.0,
    nested: { z: 1, a: 2 },
    note: "中文内容",
  }, null, 2).replace(/\n/g, "\r\n"); // 故意 CRLF，测试换行宽恕

  const roots = [ROOT_A, ROOT_B];
  const normA = normalize(raw(ROOT_A), roots);

  const cases = [];
  const check = (name, actual, wantDetected) => {
    const pass = actual === wantDetected;
    cases.push(pass);
    console.log(`  ${pass ? "ok " : "FAIL"} ${name}: 检出=${actual} 期望=${wantDetected}`);
  };
  const mutated = (fn) => normalize(fn(raw(ROOT_B)), roots);
  const diffDetected = (fn) => mutated(fn) !== normA;

  console.log("宽恕场景（归一化后应相等 → 检出=false）:");
  check("换根 + CRLF + 等价输出", normA !== normalize(raw(ROOT_B), roots), false);
  check("时间戳变化", diffDetected((s) => s.replace(ISO, "1999-01-01T00:00:00Z")), false);
  check("UUID 变化", diffDetected((s) => s.replace(UUID, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")), false);
  check("浮点表示 1.0 vs 1", normalize('{"r": 1.0, "z": {"b": 1, "a": 2}}') !== normalize('{"z": {"a": 2, "b": 1}, "r": 1}'), false);
  check("JSON 键序", normalize('{"a":1,"b":2}') !== normalize('{"b":2,"a":1}'), false);

  console.log("变异场景（应检出 → 检出=true）:");
  check("改一个值（rows 3→4）", diffDetected((s) => s.replace('"rows": 3', '"rows": 4')), true);
  check("加一个键", diffDetected((s) => s.replace(/\r\n\}$/, ',\r\n  "extra": 1\r\n}')), true);
  check("改路径尾部（old-input.csv→renamed.csv）", diffDetected((s) => s.replace("old-input.csv", "renamed.csv")), true);
  check("改内容文本（中文）", diffDetected((s) => s.replace("中文内容", "中文内容!")), true);
  check("删一个字段", diffDetected((s) => s.replace(/"ratio": 1,\r?\n/, "")), true);
  check("改数值语义（rows 3→3.5）", diffDetected((s) => s.replace('"rows": 3', '"rows": 3.5')), true);

  console.log("allowlist 场景:");
  {
    const entries = [{ file: "*.parse.json", pattern: "Parse error: ", reason: "sdk 错误枚举前缀" }];
    const a = normalize('{"error": "CSV 行解析失败: x"}', []);
    const b = normalize('{"error": "Parse error: CSV 行解析失败: x"}', []);
    check("allowlist 剥离后相等", applyAllowlist(a, entries, "gbk.parse.json") !== applyAllowlist(b, entries, "gbk.parse.json"), false);
    check("allowlist 不匹配文件不生效", applyAllowlist(a, entries, "normal.q_all.json") !== applyAllowlist(b, entries, "normal.q_all.json"), true);
  }

  const failed = cases.filter((p) => !p).length;
  console.log(failed === 0 ? "self-test PASS" : `self-test FAIL (${failed})`);
  return failed === 0;
}
// ── main ──

const argv = process.argv.slice(2);
if (argv[0] === "--self-test") {
  process.exit(selfTest() ? 0 : 1);
} else if (argv.length === 2) {
  const allow = loadAllowlist(join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "allowlist.toml"));
  const { onlyOld, onlyNew, diffs } = compareDirs(argv[0], argv[1], allow);
  for (const f of onlyOld) console.log(`ONLY-IN-OLD: ${f}`);
  for (const f of onlyNew) console.log(`ONLY-IN-NEW: ${f}`);
  for (const d of diffs) {
    console.log(`DIFF: ${d.file} @ line ${d.detail.line}`);
    console.log(`  - ${d.detail.old}`);
    console.log(`  + ${d.detail.new}`);
  }
  if (onlyOld.length + onlyNew.length + diffs.length === 0) {
    console.log("PASS");
    process.exit(0);
  }
  console.log(`FAIL: ${diffs.length} diff, ${onlyOld.length + onlyNew.length} only-in-one-side`);
  process.exit(1);
} else {
  console.log("用法: bun tools/parity/compare.mjs <old-out-dir> <new-out-dir> | --self-test");
  process.exit(2);
}
