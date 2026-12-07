// ── 压测数据写出（手动模式）──
// 用法: bun run gen:data
// 把生成器产出的数据写入 public/test-data/，供工具区页面直接打开、肉眼压测。
// E2E / vitest 直接用内存生成器，不依赖落盘文件。

import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  csvToText,
  generateBackupTree,
  generateCsvRows,
  generateTextLines,
} from "../../src/lib/gen-data";

const OUT_DIR = resolve(import.meta.dirname, "../../public/test-data");

const ROW_COUNT = 100_000;

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });

  const csv = generateCsvRows(ROW_COUNT);
  await writeFile(resolve(OUT_DIR, "100k-lines.csv"), csvToText(csv), "utf8");

  const text = generateTextLines(ROW_COUNT);
  await writeFile(resolve(OUT_DIR, "100k-lines.txt"), text.join("\n"), "utf8");

  const tree = generateBackupTree();
  await writeFile(resolve(OUT_DIR, "backup-tree.json"), JSON.stringify(tree), "utf8");

  console.log(`[gen-data] wrote ${ROW_COUNT.toLocaleString()} rows → public/test-data/`);
}

main().catch((err) => {
  console.error("[gen-data] failed:", err);
  process.exit(1);
});