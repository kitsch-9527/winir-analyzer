// ── L1 浏览器性能回归：CSV 表格（软阈值 + 趋势报告）──
//
// 注意：@playwright/test 尚未安装（依赖策略：已有依赖优先，不可在此任务中 bun add）。
// 本 spec 已就绪待跑：`bun run perf:e2e`（安装后）。当前可运行验证 = 纯 vitest
// （apps/gui/src/lib/perf-report.test.ts）。
//
// 设计：
//   - 数据 = gen-data.ts 的确定性生成器（generateCsvRows + csvToText），行数 = PERF_ROWS。
//   - Mock = 复用 e2e/tauri-mock.ts（tauriMockScript）注入 __TAURI_INTERNALS__，
//     再叠加一层覆盖脚本绑定 window.__CSV__ / window.__REPORT__ 并把 load_csv /
//     query_csv / get_manifest / store_csv_table 覆写为现代 TableData 形状。
//   - 三个指标：initialRenderMs / scrollFps / searchFilterMs。
//   - 结果落盘 e2e/perf/perf-results.json，与 perf-baseline.json 用纯函数对比；
//     回归打印 RED（console.log），但不 expect 失败（软阈值）。
//   - 设置 UPDATE_BASELINE=1 刷新基线（机器相关）。
//
// 名词约定（与 perf-report.ts 一致）：
//   - 延迟类 *Ms：越大越差；吞吐类 *Fps：越大越好。

import { test, expect } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { tauriMockScript } from "../tauri-mock";
import { generateCsvRows, csvToText } from "../../src/lib/gen-data";
import {
  loadBaseline,
  saveBaseline,
  compareToBaseline,
  renderReport,
  HIGHER_IS_BETTER_KEYS,
  type PerfFileIo,
  type PerfMetrics,
} from "../../src/lib/perf-report";

// ── 配置 ──────────────────────────────────────────────────────────────

const ROW_COUNT = Number(process.env.PERF_ROWS) || 10_000;
/** 滚动采样时长（ms）。 */
const SCROLL_DURATION_MS = 3_000;
/** 软阈值幅度（与 perf-report.ts 默认一致，可经这里透传）。 */
const MARGIN_RATIO = 0.3;
/** 确定性命中 level 列（约 25% 行）的搜索词。 */
const SEARCH_TERM = "ERROR";

const CSV_DATA = generateCsvRows(ROW_COUNT);
const CSV_TEXT = csvToText(CSV_DATA);

/** Mock manifest：单个 csv-table 源，data.tsx 会自动选中并渲染。 */
const REPORT = {
  config_name: "perf-mock",
  time: "2026-08-23T00:00:00+08:00",
  total_seconds: 1,
  error: null,
  summary: { total: 1, passed: 1, failed: 0, skipped: 0 },
  sources: [
    {
      path: "system/procList.csv",
      module: "process-tree",
      label: "进程列表",
      render: "csv-table",
      badge: 0,
      duration: 0.1,
      summary: `${ROW_COUNT} rows`,
      error: null,
      group: null,
      files: null,
    },
  ],
  variables: {},
};

test.beforeEach(async ({ page }) => {
  const reportText = JSON.stringify(REPORT);

  // 1) 复用 tauri-mock：标准 __TAURI_INTERNALS__ 桩（path/fs/peek_report/sort_rows…）
  await page.addInitScript(
    tauriMockScript({ process: CSV_TEXT, report_json: reportText }),
  );

  // 2) 叠加：绑定 __CSV__ / __REPORT__，并把数据关键命令覆写为现代形状。
  await page.addInitScript(
    ({ csvText, reportText: rt }) => {
      const gWin = window as unknown as Record<string, unknown>;
      gWin.__CSV__ = csvText;
      gWin.__REPORT__ = JSON.parse(rt);

      const tauri = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (cmd: string, args?: unknown, options?: unknown) => unknown;
          };
        }
      ).__TAURI_INTERNALS__;
      const original = tauri.invoke.bind(tauri);

      const splitCsv = (text: string): string[] =>
        text.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim());

      tauri.invoke = (cmd: string, args?: unknown): unknown => {
        const a = (args ?? {}) as Record<string, unknown>;
        if (cmd === "get_manifest") return gWin.__REPORT__;
        if (cmd === "store_csv_table") return undefined; // no-op：注册成功 → 前端走 Rust 加速路径
        if (cmd === "load_csv") {
          const lines = splitCsv(gWin.__CSV__ as string);
          if (lines.length === 0) return { headers: [], rows: [], column_value_counts: [] };
          const headerNames = lines[0].split(",");
          const rows: string[][] = [];
          for (let i = 1; i < lines.length; i++) rows.push(lines[i].split(","));
          return {
            headers: headerNames.map((name) => ({ name, col_type: "String" })),
            rows,
            column_value_counts: [],
          };
        }
        if (cmd === "query_csv") {
          const lines = splitCsv(gWin.__CSV__ as string);
          const rows: string[][] = [];
          for (let i = 1; i < lines.length; i++) rows.push(lines[i].split(","));
          const payload = a.payload as { offset?: number; limit?: number } | undefined;
          const offset = payload?.offset ?? 0;
          const limit = payload?.limit ?? 200;
          return { rows: rows.slice(offset, offset + limit), total: rows.length, offset, limit };
        }
        return original(cmd, args);
      };
    },
    { csvText: CSV_TEXT, reportText },
  );
});

// ── 指标 ──────────────────────────────────────────────────────────────

interface ScrollSample {
  frames: number;
  elapsedMs: number;
  scrollFps: number;
  error?: string;
}

interface SearchSample {
  searchFilterMs: number;
  before: string;
  after: string;
  error?: string;
}

test("性能趋势：CSV 表格 initialRenderMs / scrollFps / searchFilterMs", async ({ page }) => {
  test.setTimeout(120_000);
  process.stdout.write(
    `[perf] rows=${ROW_COUNT} scrollDuration=${SCROLL_DURATION_MS}ms margin=${MARGIN_RATIO}\n`,
  );

  // ── 0. 预热导航：首次进入含 Vite dev transform 冷启动，不计入指标 ──
  await page.goto(`/data?root=${encodeURIComponent("/perf")}`);
  const firstRow = page.locator('[data-testid="csv-row-0"]');
  await firstRow.waitFor({ state: "visible", timeout: 60_000 });

  // ── 1. initialRenderMs：reload 开始 → 首行数据可见 ──
  const renderStart = Date.now();
  await page.reload();
  await firstRow.waitFor({ state: "visible", timeout: 60_000 });
  const initialRenderMs = Date.now() - renderStart;

  // ── 2. scrollFps：~3s 程序化滚动（120px/16ms），累计 rAF 帧数 / 秒 ──
  const scroll = await page.evaluate(
    async (durationMs: number): Promise<ScrollSample> => {
      const row = document.querySelector('[data-testid^="csv-row-"]');
      if (!row) return { frames: 0, elapsedMs: 0, scrollFps: 0, error: "未找到 csv-row（表格未渲染）" };

      // 从首行起向上找最近的可滚动容器（虚拟滚动容器）
      let scroller = row.parentElement as HTMLElement | null;
      while (scroller && scroller !== document.body) {
        const cs = getComputedStyle(scroller);
        if (
          scroller.scrollHeight > scroller.clientHeight + 1 &&
          (cs.overflowY === "auto" || cs.overflowY === "scroll")
        ) {
          break;
        }
        scroller = scroller.parentElement as HTMLElement | null;
      }
      if (!scroller || scroller === document.body) {
        return { frames: 0, elapsedMs: 0, scrollFps: 0, error: "未找到可滚动容器" };
      }

      let frames = 0;
      let stopped = false;
      const tick = () => {
        frames += 1;
        if (!stopped) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);

      const start = performance.now();
      const interval = setInterval(() => {
        const maxScroll = scroller.scrollHeight - scroller.clientHeight;
        if (scroller.scrollTop >= maxScroll - 1) scroller.scrollTop = 0;
        else scroller.scrollTop += 120;
      }, 16);

      await new Promise((resolve) => setTimeout(resolve, durationMs));
      stopped = true;
      clearInterval(interval);
      const elapsedMs = performance.now() - start;
      return { frames, elapsedMs, scrollFps: frames / (elapsedMs / 1000) };
    },
    SCROLL_DURATION_MS,
  );
  if (scroll.error) throw new Error(`scrollFps 采样失败：${scroll.error}`);
  const scrollFps = scroll.scrollFps;

  // ── 3. searchFilterMs：输入搜索词 → 行数指示文本变化 ──
  const search = await page.evaluate(
    async (term: string): Promise<SearchSample> => {
      const input = document.querySelector(
        'input[placeholder="搜索所有列..."]',
      ) as HTMLInputElement | null;
      if (!input) return { searchFilterMs: 0, before: "", after: "", error: "未找到搜索输入框" };

      const readCounter = () =>
        document.querySelector(".tabular-nums")?.textContent ?? "";
      const before = readCounter();
      if (before === "") {
        return { searchFilterMs: 0, before, after: "", error: "未找到行数指示（.tabular-nums）" };
      }

      const start = performance.now();
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      if (!setter) return { searchFilterMs: 0, before, after: "", error: "无 value setter" };
      setter.call(input, term);
      input.dispatchEvent(new Event("input", { bubbles: true }));

      return await new Promise<SearchSample>((resolve) => {
        const deadline = performance.now() + 15_000;
        const poll = () => {
          const after = readCounter();
          if (after !== before || performance.now() >= deadline) {
            resolve({ searchFilterMs: performance.now() - start, before, after });
          } else {
            requestAnimationFrame(poll);
          }
        };
        requestAnimationFrame(poll);
      });
    },
    SEARCH_TERM,
  );
  if (search.error) throw new Error(`searchFilterMs 采样失败：${search.error}`);

  // ── 4. 落盘 + 对比 + 软阈值报告 ──
  const metrics: PerfMetrics = { initialRenderMs, scrollFps, searchFilterMs };
  const here = fileURLToPath(new URL(".", import.meta.url));
  const io: PerfFileIo = {
    readFileSync: (p) => fs.readFileSync(p, "utf8"),
    writeFileSync: (p, c) => fs.writeFileSync(p, c, "utf8"),
    mkdirSync: (d) => fs.mkdirSync(d, { recursive: true }),
  };
  const resultsPath = path.join(here, "perf-results.json");
  const baselinePath = path.join(here, "perf-baseline.json");

  io.mkdirSync(here);
  io.writeFileSync(resultsPath, JSON.stringify(metrics, null, 2) + "\n");
  process.stdout.write(`[perf] 结果已写入 ${resultsPath}\n`);

  const baseline = loadBaseline(baselinePath, io);
  const { regressions } = compareToBaseline(metrics, baseline, MARGIN_RATIO);
  console.log("\n" + renderReport(metrics, baseline, regressions, { marginRatio: MARGIN_RATIO }));

  if (process.env.UPDATE_BASELINE) {
    saveBaseline(metrics, baselinePath, io);
    process.stdout.write(`[perf] UPDATE_BASELINE=1：已刷新基线 -> ${baselinePath}\n`);
  }

  // ── 5. 稳健性断言（非阈值）：网格确实渲染 + 采样有效；回归只报告不阻断 ──
  expect(search.after).not.toBe(search.before);
  expect(initialRenderMs).toBeGreaterThan(0);
  expect(scrollFps).toBeGreaterThan(0);
  expect(searchFilterMs).toBeGreaterThan(0);

  // 帮助区分方向语义：打印当前基线与高低方向，便于人工判读 RED 条目
  console.log(
    `[perf] 说明：${[...HIGHER_IS_BETTER_KEYS].map((k) => `${k} 越高越好`).join("，")}；其余 *Ms 越低越好。`,
  );
});