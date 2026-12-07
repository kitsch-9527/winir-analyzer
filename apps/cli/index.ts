import { resolve } from "node:path";
import { stat } from "node:fs/promises";

async function main() {
  const input = process.argv[2];
  if (!input || process.argv.length !== 3) {
    throw new Error("用法: bun apps/cli/index.ts <证据目录或 report.json>");
  }
  const path = (await stat(input)).isDirectory() ? resolve(input, "report.json") : input;
  const report = await Bun.file(path).json();
  if (report?.renderer_version !== 3 || !Array.isArray(report.sources)) {
    throw new Error("需要 renderer_version 为 3 且包含 sources 数组的 report.json");
  }
  const sources = report.sources.map((source: Record<string, unknown>, index: number) => {
    if (!source || typeof source.path !== "string" || typeof source.badge !== "number") {
      throw new Error(`sources[${index}] 缺少有效的 path 或 badge`);
    }
    const status = source.badge === 0 ? "passed" : source.badge === 1 ? "failed" : "skipped";
    return { ...source, status };
  });
  console.log(JSON.stringify({ config_name: report.config_name, sources }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
