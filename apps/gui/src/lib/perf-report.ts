// ── L1 性能回归报告核心（纯 TS，零依赖，可单测 / 可被 E2E spec 引用）──
// 设计意图：把"软阈值 + 趋势报告"的判定逻辑抽成纯函数，
//   由 vitest（src/lib/perf-report.test.ts）与 e2e/perf/table-perf.spec.ts 共用。
//
// 判定约定：
//   - 延迟类指标（*Ms）：越大越差 → 回归 = actual > baseline * (1 + marginRatio)
//   - 吞吐类指标（*Fps）：越大越好 → 回归 = actual < baseline / (1 + marginRatio)
//   - 软阈值：报告标 RED，但**不阻断**测试（baseline 是机器相关的，趋势报告而非硬门槛）。
//
// 文件 IO 通过 PerfFileIo 注入：
//   - E2E spec 传 node:fs 适配器；
//   - 单测传内存 fake（无 FS）；
//   - 不注入时默认 NOOP_IO：loadBaseline 捕获异常 → 返回默认基线（"文件缺失/损坏"兜底）。

export type PerfMetrics = Record<string, number>;

/** 已知指标 key（决定报告列、默认基线、保存时的 key 归一）。 */
export const PERF_METRIC_KEYS = [
  "initialRenderMs",
  "scrollFps",
  "searchFilterMs",
] as const;

/** 吞吐类（越高越好）的 key 集合。 */
export const HIGHER_IS_BETTER_KEYS = new Set<string>(["scrollFps"]);

/** 文件缺失 / 损坏时的兜底基线（占位值；机器实测后由 UPDATE_BASELINE 刷新）。 */
export const DEFAULT_BASELINE: PerfMetrics = {
  initialRenderMs: 2000,
  scrollFps: 30,
  searchFilterMs: 500,
};

/**
 * e2e/perf 目录下的默认文件路径（相对 process.cwd()）。
 * 供顶部注释 / 默认参数使用；具体运行以 spec 里基于 import.meta.url 的绝对路径为准。
 */
export const DEFAULT_PERF_DIR = "e2e/perf";
export const DEFAULT_BASELINE_PATH = `${DEFAULT_PERF_DIR}/perf-baseline.json`;
export const DEFAULT_RESULTS_PATH = `${DEFAULT_PERF_DIR}/perf-results.json`;

/** 最小文件 IO 面：由宿主注入；单测可完全不注入。 */
export interface PerfFileIo {
  /** 读取文本；文件不存在 / 不可读时抛出。 */
  readFileSync(filePath: string): string;
  /** 写入文本（覆盖）。 */
  writeFileSync(filePath: string, content: string): void;
  /** 确保目录存在（可递归创建）。 */
  mkdirSync(dirPath: string): void;
}

/** 无 FS 的默认 IO：loadBaseline 捕获异常 → 默认基线；saveBaseline 变成 no-op。 */
export const NOOP_IO: PerfFileIo = {
  readFileSync: () => {
    throw new Error(
      "PerfFileIo 未注入（NOOP_IO）。请在 E2E spec 传入 node:fs 适配器，或在单测传入内存 fake。",
    );
  },
  writeFileSync: () => {},
  mkdirSync: () => {},
};

/** 纯函数：把未校验文本解析为 PerfMetrics；null / 损坏 → 用默认基线兜底。 */
export function parseBaselineJson(text: string | null | undefined): PerfMetrics {
  const result: PerfMetrics = { ...DEFAULT_BASELINE };
  if (!text) return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return result;
  }
  if (typeof parsed !== "object" || parsed === null) return result;
  const record = parsed as Record<string, unknown>;
  for (const key of PERF_METRIC_KEYS) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      result[key] = value;
    }
  }
  return result;
}

/** 纯函数：从路径字符串取所在目录（兼容 / 与 \，无需 node:path）。 */
export function dirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx < 0 ? "." : filePath.slice(0, idx);
}

/**
 * 读取基线：
 * - 文件缺失 / 损坏（io.readFileSync 抛错 / JSON 解析失败）→ 返回默认基线兜底；
 * - 默认不注入 io（NOOP_IO）→ 同样兜底，保证无 FS 也能用。
 */
export function loadBaseline(
  filePath: string = DEFAULT_BASELINE_PATH,
  io: PerfFileIo = NOOP_IO,
): PerfMetrics {
  try {
    return parseBaselineJson(io.readFileSync(filePath));
  } catch {
    return { ...DEFAULT_BASELINE };
  }
}

/** 保存基线：只写已知 key，缺失/非法值用默认基线补齐。 */
export function saveBaseline(
  metrics: PerfMetrics,
  filePath: string = DEFAULT_BASELINE_PATH,
  io: PerfFileIo = NOOP_IO,
): void {
  const payload: PerfMetrics = {};
  for (const key of PERF_METRIC_KEYS) {
    const value = metrics[key];
    payload[key] =
      typeof value === "number" && Number.isFinite(value)
        ? value
        : DEFAULT_BASELINE[key];
  }
  io.mkdirSync(dirOf(filePath));
  io.writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n");
}

export interface Regression {
  key: string;
  actual: number;
  baseline: number;
  /** 偏离基线幅度（>1 = 劣化）：延迟类 = actual/baseline；吞吐类 = baseline/actual。 */
  ratio: number;
}

export interface CompareResult {
  regressions: Regression[];
}

/**
 * 软阈值对比：返回超阈值的回归项（不抛错、不决定测试成败）。
 * 默认 marginRatio = 0.3 → 延迟类超过基线 30%、吞吐类低于基线 30% 视为回归。
 */
export function compareToBaseline(
  metrics: PerfMetrics,
  baseline: PerfMetrics,
  marginRatio = 0.3,
): CompareResult {
  const regressions: Regression[] = [];
  for (const key of PERF_METRIC_KEYS) {
    const actual = metrics[key];
    const base = baseline[key];
    if (typeof actual !== "number" || typeof base !== "number") continue;
    if (!Number.isFinite(actual) || !Number.isFinite(base) || base <= 0) continue;
    const higherIsBetter = HIGHER_IS_BETTER_KEYS.has(key);
    const regressed = higherIsBetter
      ? actual < base / (1 + marginRatio)
      : actual > base * (1 + marginRatio);
    if (regressed) {
      regressions.push({
        key,
        actual,
        baseline: base,
        ratio: higherIsBetter ? base / actual : actual / base,
      });
    }
  }
  return { regressions };
}

export interface RenderReportOptions {
  marginRatio?: number;
  /** 默认 true：回归行 / 汇总用 ANSI RED（\x1b[31m）。 */
  color?: boolean;
}

function formatMetric(value: number | undefined, unit: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return `${value.toFixed(1)}${unit}`;
}

function paintRed(line: string): string {
  return `\x1b[31m${line}\x1b[39m`;
}

/** 可读文本报告：列出各指标 实际/基线/判定；回归项标 RED。 */
export function renderReport(
  metrics: PerfMetrics,
  baseline: PerfMetrics,
  regressions: Regression[],
  options: RenderReportOptions = {},
): string {
  const marginRatio = options.marginRatio ?? 0.3;
  const color = options.color ?? true;
  const regressionKeys = new Set(regressions.map((r) => r.key));

  const pad = (s: string, n: number) => s.padEnd(n);
  const lines: string[] = [];
  lines.push("CSV 表格 L1 性能趋势报告（软阈值，仅报告不作断言）");
  const header = `${pad("指标", 16)}${pad("实际值", 14)}${pad("基线值", 14)}判定`;
  lines.push("=".repeat(header.length));
  lines.push(header);
  lines.push("-".repeat(header.length));

  for (const key of PERF_METRIC_KEYS) {
    const actual = metrics[key];
    const base = baseline[key];
    const unit = HIGHER_IS_BETTER_KEYS.has(key) ? "fps" : "ms";
    const isRegression = regressionKeys.has(key);
    let line = `${pad(key, 16)}${pad(formatMetric(actual, unit), 14)}${pad(
      formatMetric(base, unit),
      14,
    )}${isRegression ? "回归" : "OK"}`;
    if (color && isRegression) line = paintRed(line);
    lines.push(line);
  }

  lines.push("");
  if (regressions.length === 0) {
    lines.push("回归：无");
  } else {
    for (const r of regressions) {
      const note = HIGHER_IS_BETTER_KEYS.has(r.key)
        ? `实际 ${r.actual.toFixed(1)} < 基线下限`
        : `实际 ${r.actual.toFixed(1)} > 基线上限`;
      const summary = `回归 ${r.key}: ${r.ratio.toFixed(2)}x（${note}）`;
      lines.push(color ? paintRed(summary) : summary);
    }
  }
  lines.push(`marginRatio=${marginRatio}；软阈值：本报告仅标 RED，不决定测试成败。`);
  return `${lines.join("\n")}\n`;
}