import { resolve } from "node:path";
import { stat } from "node:fs/promises";

import { indexReport } from "./report";

async function main() {
  const input = process.argv[2];
  if (!input || process.argv.length !== 3) {
    throw new Error("用法: bun apps/cli/index.ts <证据目录或 report.json>");
  }
  const path = (await stat(input)).isDirectory() ? resolve(input, "report.json") : input;
  const report: unknown = await Bun.file(path).json();
  console.log(JSON.stringify(indexReport(report), null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
