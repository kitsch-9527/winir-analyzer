// 迁移测试 fixtures 生成器
// 用法: bun tests/fixtures/gen/build.mjs  （幂等：重复运行产出字节级相同的文件）
// 原则: 只产合成样本，不含任何真实采集数据；大样本(evtx/zip)由后续阶段的专用脚本生成。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function put(rel, content, enc = "utf8") {
  const p = join(ROOT, rel);
  mkdirSync(dirname(p), { recursive: true });
  const data = enc === "base64" ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
  writeFileSync(p, data);
  console.log("wrote", rel);
}

// ── csv ──
// 表头 + 20 行；含中文字段、带引号的含逗号字段、含转义双引号的字段。
{
  const header = "id,名称,数值,备注\n";
  const rows = Array.from({ length: 20 }, (_, i) => {
    const id = i + 1;
    if (id === 3) return `${id},"含,逗号",${id * 10},"引号""嵌套""测试"\n`;
    if (id === 7) return `${id},"引号""嵌套",70,普通\n`;
    if (id === 13) return `${id},中文值,130,"含,逗号和""引号"\n`;
    return `${id},样本_${id},${id * 10},备注${id}\n`;
  }).join("");
  put("csv/normal.csv", header + rows);
  put("csv/empty.csv", "id,名称,数值,备注\n");
  // 前 9 行正常，第 10 行只有 2 列（应为 4 列）
  put(
    "csv/broken.csv",
    header +
      Array.from({ length: 9 }, (_, i) => `${i + 1},样本_${i + 1},${(i + 1) * 10},备注${i + 1}\n`).join("") +
      "10,残缺行\n",
  );
  // GBK 编码样本（内容: 名称,数量,备注\n扳手,2,"含,逗号"\n螺丝刀,5,正常\n）
  put("csv/gbk.csv", "w/uzxizK/cG/LLG416IKsOLK1iwyLCK6rCy2urrFIgrC3cu/tbYsNSzV/bOjCg==", "base64");
}

// ── text ──
{
  const lines = [
    "第一行：普通 ASCII 与中文混排 mixed content",
    "第二行：日志样式 [INFO] service started",
    "[ERROR] 2026-01-01T00:00:00Z 连接超时 connection timeout",
    "第四行",
    "fifth line, trailing",
  ];
  put("text/normal.txt", lines.join("\n") + "\n");
  put("text/empty.txt", "");
  // 含 NUL 与其他控制字节，验证二进制容忍度
  put(
    "text/binary-ish.txt",
    Buffer.concat([Buffer.from("文本开头 text start\n", "utf8"), Buffer.from([0x00, 0x01, 0x02, 0xff]), Buffer.from("\n结尾 end\n", "utf8")]),
  );
}

// ── json ──
{
  const normal = {
    name: "嵌套样本",
    count: 42,
    ratio: 0.25,
    tags: ["alpha", "beta", "中文标签"],
    nested: { level1: { level2: { deep: true, items: [1, 2, 3] } } },
    records: [
      { id: 1, score: 98.5, ok: true },
      { id: 2, score: 77.25, ok: false },
    ],
    empty_list: [],
    null_value: null,
  };
  put("json/normal.json", JSON.stringify(normal, null, 2) + "\n");
  // 截断损坏：合法 JSON 的前缀
  put("json/broken.json", '{\n  "name": "残缺样本",\n  "items": [1, 2, 3,\n  "nested": {"a": 1');
}

// ── reg ──
{
  const normal = [
    "Windows Registry Editor Version 5.00",
    "",
    "[HKEY_CURRENT_USER\\Software\\HotechFixture]",
    "\"Version\"=\"1.0.0\"",
    "\"InstallTime\"=hex(b):00,20,5b,0e,18,eb,dc,01",
    "",
    "[HKEY_CURRENT_USER\\Software\\HotechFixture\\SubKey1]",
    "\"Enabled\"=dword:00000001",
    "\"Path\"=\"C:\\\\Program Files\\\\Hotech\"",
    "",
    "[HKEY_CURRENT_USER\\Software\\HotechFixture\\SubKey2]",
    "\"Count\"=dword:0000002a",
    "",
  ].join("\r\n");
  put("reg/normal.reg", normal);
  // 截断损坏：头部 + 半个键
  put("reg/broken.reg", "Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\HotechFix");
}

// ── report（目录形态证据包：manifest + 1 个 csv 成员）──
{
  put(
    "report/minimal-report/report.json",
    JSON.stringify(
      {
        config_name: "minimal-fixture",
        time: "2026-01-01T00:00:00Z",
        total_seconds: 1.5,
        error: null,
        summary: { total: 2, passed: 2, failed: 0, skipped: 0 },
        variables: {},
        sources: [
          {
            path: "data/members.csv",
            module: "csv",
            label: "成员样例",
            render: "csv-table",
            badge: 2,
            duration: 1.5,
            summary: "2 行合成数据",
            error: null,
          },
        ],
      },
      null,
      2,
    ) + "\n",
  );
  put(
    "report/minimal-report/data/members.csv",
    "编号,项目,结果\n1,用例一,PASS\n2,用例二,PASS\n",
  );
}

// evtx/ 大样本目录由 stage-05 的生成脚本填充，此处仅保证目录存在。
mkdirSync(join(ROOT, "evtx"), { recursive: true });

console.log("done.");
