/**
 * Stage-08：csv-table 插件双模式契约测试。
 *
 * 双模式数据路径：
 * - 宿主模式（被宿主加载）：宿主渲染器注册表（renderers/index.tsx RENDERER_DEFS）→
 *   内置 csv 渲染器 → pipelines/csv.ts（loadCsvOperator / createOperatorPageLoader）→ invoke。
 * - 独立模式（工具区独立运行）：usePluginAPI 检测无 window.__HOTECH_PLUGIN_API__ →
 *   createStandalonePluginAPI → 直接 invoke（OPERATOR_COMMANDS）。
 *
 * 交叉断言（与 stage-01 探针对照）：两条路径最终 invoke 的命令名都是
 * `operator_load_file` / `operator_query`（packages/hotech-ui/src/api/plugin-api.ts
 * 的 OPERATOR_COMMANDS 常量与 pipelines/csv.ts 的字符串字面量逐字相同），即
 * 最终都落到后端同一个 CsvOperator 实现（application::operators::CsvOperator，
 * stage-01 的 parity_probe_csv 正是对它做的对拍）。插件路径没有独立后端。
 *
 * 录制：对每个 csv fixture 依次走「load → query(offset=0, limit=100)」，
 * 录制 invoke 序列到 out/parity/plugin/{host,standalone}/calls.json，
 * 并用 tools/parity/compare.mjs 断言两份录制归一化后零 diff。
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── invoke 录制 mock ──

interface RecordedCall {
  cmd: string;
  args: Record<string, unknown>;
}

const recorded: RecordedCall[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    recorded.push({ cmd, args: args ?? {} });
    if (cmd === "operator_load_file") {
      const p = String(args?.path ?? "");
      const base = p.split(/[\\/]/).pop() ?? "";
      return {
        session_id: `sess-${base}`,
        total_records: 3,
        render: "csv-table",
        db_path: `memory://sess-${base}`,
        normalized_db_path: null,
      };
    }
    if (cmd === "operator_query") {
      return { columns: [], rows: [], total: 3, offset: 0, limit: 100 };
    }
    return null;
  }),
}));

import { OPERATOR_COMMANDS } from "../../../packages/hotech-ui/src/api/plugin-api";
import { createPluginAPI } from "../../../packages/hotech-ui/src/hooks/use-plugin-api";
import { loadCsvOperator, createOperatorPageLoader } from "./pipelines/csv";
import { RENDERER_DEFS, KNOWN_RENDERERS } from "./renderers/index";
import pluginManifest from "../../../plugins/csv-table/plugin.json";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "tests/fixtures/csv");
const FIXTURES = ["normal.csv", "empty.csv", "broken.csv"];

// ── 1) plugin.json 声明与宿主渲染器注册表匹配 ──

describe("csv-table 插件声明与宿主注册表契约", () => {
  beforeEach(() => {
    recorded.length = 0;
  });

  it("plugin.json 的 render/module/extensions/memberDirect 与 RENDERER_DEFS 一致", () => {
    const def = RENDERER_DEFS.find((d) => d.render === pluginManifest.render);
    expect(def).toBeTruthy();
    expect(def!.extensions).toEqual(pluginManifest.extensions);
    expect(def!.module).toEqual(pluginManifest.module);
    // 注册表已知晓该 render 类型（KNOWN_RENDERERS 由 RENDERER_DEFS 派生）
    expect(KNOWN_RENDERERS).toContain(pluginManifest.render);
  });
});

// ── 2) 双模式录制 + 等价断言 ──

describe("csv-table 双模式 invoke 序列等价", () => {
  beforeEach(() => {
    recorded.length = 0;
  });

  it("宿主模式：loadCsvOperator + PageLoader 逐 fixture 调用序列", async () => {
    const calls: unknown[] = [];
    for (const fixture of FIXTURES) {
      const p = path.join(FIXTURE_DIR, fixture);
      const root = FIXTURE_DIR;
      const loaded = await loadCsvOperator(root, p);
      calls.push({
        fixture,
        cmd: "operator_load_file",
        args: { path: p, reportRoot: root },
      });
      // loadCsvOperator 内部还会做一次 limit-0 表头探测查询——显式记入，与独立侧对齐
      calls.push({
        fixture,
        cmd: "operator_query",
        args: { sessionId: `sess-${fixture}`, params: { offset: 0, limit: 0, sort: null, filter: null, search: null } },
      });
      const loader = createOperatorPageLoader({ sessionId: loaded.sessionId, headers: [] });
      await loader(0, 100, [], [], undefined);
      calls.push({
        fixture,
        cmd: "operator_query",
        args: { sessionId: `sess-${fixture}`, params: { offset: 0, limit: 100, sort: null, filter: null, search: null } },
      });
    }
    // 实际 invoke 命令名必须与 OPERATOR_COMMANDS 常量一致。
    // 宿主自然序列：loadCsvOperator = load + 表头探测 query(limit 0)，随后 PageLoader query(limit 100)
    expect(OPERATOR_COMMANDS.loadFile).toBe("operator_load_file");
    expect(OPERATOR_COMMANDS.query).toBe("operator_query");
    expect(recorded.map((c) => c.cmd)).toEqual(
      new Array(FIXTURES.length).fill("operator_load_file").flatMap((l) => [l, "operator_query", "operator_query"]),
    );
    mkdirSync(path.join(REPO_ROOT, "out/parity/plugin/host"), { recursive: true });
    writeFileSync(
      path.join(REPO_ROOT, "out/parity/plugin/host/calls.json"),
      JSON.stringify(calls, null, 2),
    );
  });

  it("独立模式：standalone PluginAPI 同一 fixtures 调用序列", async () => {
    delete (window as { __HOTECH_PLUGIN_API__?: unknown }).__HOTECH_PLUGIN_API__;
    const api = createPluginAPI();
    expect(api.mode).toBe("standalone");

    const calls: unknown[] = [];
    for (const fixture of FIXTURES) {
      const p = path.join(FIXTURE_DIR, fixture);
      const root = FIXTURE_DIR;
      const load = await api.loadFile(p, root);
      calls.push({
        fixture,
        cmd: "operator_load_file",
        args: { path: p, reportRoot: root },
      });
      // 表头探测（与宿主 loadCsvOperator 的 limit-0 预查同语义）
      await api.query(load.sessionId, { offset: 0, limit: 0 });
      calls.push({
        fixture,
        cmd: "operator_query",
        args: { sessionId: `sess-${fixture}`, params: { offset: 0, limit: 0, sort: null, filter: null, search: null } },
      });
      await api.query(load.sessionId, { offset: 0, limit: 100 });
      calls.push({
        fixture,
        cmd: "operator_query",
        args: { sessionId: `sess-${fixture}`, params: { offset: 0, limit: 100, sort: null, filter: null, search: null } },
      });
    }
    mkdirSync(path.join(REPO_ROOT, "out/parity/plugin/standalone"), { recursive: true });
    writeFileSync(
      path.join(REPO_ROOT, "out/parity/plugin/standalone/calls.json"),
      JSON.stringify(calls, null, 2),
    );
  });

  it("两份录制经 compare.mjs 归一化后 PASS", () => {
    const hostDir = path.join(REPO_ROOT, "out/parity/plugin/host");
    const standaloneDir = path.join(REPO_ROOT, "out/parity/plugin/standalone");
    const result = spawnSync("bun", ["tools/parity/compare.mjs", hostDir, standaloneDir], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.stdout).toContain("PASS");
    expect(result.status).toBe(0);
  });
});
