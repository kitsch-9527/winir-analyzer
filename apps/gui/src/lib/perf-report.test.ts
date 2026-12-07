import { describe, expect, it } from "vitest";
import {
  compareToBaseline,
  DEFAULT_BASELINE,
  loadBaseline,
  parseBaselineJson,
  renderReport,
  saveBaseline,
  type PerfFileIo,
  type PerfMetrics,
} from "./perf-report";

/** 内存 fake IO：把文件系统换成 Map，单测零真实 FS。 */
function memoryIo(initial: Record<string, string> = {}): PerfFileIo & {
  files: Record<string, string>;
} {
  const files: Record<string, string> = { ...initial };
  return {
    files,
    readFileSync: (p) => {
      if (!(p in files)) throw new Error(`ENOENT: ${p}`);
      return files[p];
    },
    writeFileSync: (p, content) => {
      files[p] = content;
    },
    mkdirSync: () => {},
  };
}

describe("perf-report（L1 软阈值性能回归核心）", () => {
  it("loadBaseline：文件缺失 → 默认基线兜底", () => {
    const io = memoryIo();
    const baseline = loadBaseline("/tmp/not-exist.json", io);
    expect(baseline).toEqual(DEFAULT_BASELINE);
  });

  it("loadBaseline：文件损坏（非法 JSON）→ 默认基线兜底", () => {
    const io = memoryIo({ "/tmp/bad.json": "{oops not json" });
    const baseline = loadBaseline("/tmp/bad.json", io);
    expect(baseline).toEqual(DEFAULT_BASELINE);
  });

  it("loadBaseline：合法基线 → 解析 + 缺失 key 用默认补齐", () => {
    const io = memoryIo({ "/tmp/good.json": '{"initialRenderMs": 500}' });
    const baseline = loadBaseline("/tmp/good.json", io);
    expect(baseline).toEqual({ initialRenderMs: 500, scrollFps: 30, searchFilterMs: 500 });
  });

  it("parseBaselineJson：非数字/非法值被忽略", () => {
    const parsed = parseBaselineJson('{"initialRenderMs": "fast", "scrollFps": 60, "extra": 1}');
    expect(parsed).toEqual({ initialRenderMs: 2000, scrollFps: 60, searchFilterMs: 500 });
  });

  it("compareToBaseline：超过 margin 阈值 → 判定回归（含 actual/baseline/ratio）", () => {
    const metrics: PerfMetrics = { initialRenderMs: 3000, scrollFps: 55, searchFilterMs: 100 };
    const baseline: PerfMetrics = { initialRenderMs: 2000, scrollFps: 30, searchFilterMs: 500 };
    const { regressions } = compareToBaseline(metrics, baseline, 0.3);
    expect(regressions).toHaveLength(1);
    expect(regressions[0]).toMatchObject({
      key: "initialRenderMs",
      actual: 3000,
      baseline: 2000,
    });
    expect(regressions[0].ratio).toBeCloseTo(1.5);
  });

  it("compareToBaseline：恰在阈值边界（>= 不算回归）不判回归", () => {
    const { regressions } = compareToBaseline(
      { initialRenderMs: 2600 },
      { initialRenderMs: 2000 },
      0.3,
    );
    expect(regressions).toHaveLength(0);
  });

  it("compareToBaseline：全部低于阈值 → 无回归", () => {
    const metrics: PerfMetrics = { initialRenderMs: 1500, scrollFps: 55, searchFilterMs: 200 };
    const baseline: PerfMetrics = { initialRenderMs: 2000, scrollFps: 30, searchFilterMs: 500 };
    expect(compareToBaseline(metrics, baseline, 0.3).regressions).toHaveLength(0);
  });

  it("compareToBaseline：吞吐类（scrollFps）低于基线 → 回归", () => {
    const { regressions } = compareToBaseline(
      { scrollFps: 20 },
      { scrollFps: 30 },
      0.3,
    );
    expect(regressions).toHaveLength(1);
    expect(regressions[0].key).toBe("scrollFps");
    expect(regressions[0].ratio).toBeCloseTo(1.5);
  });

  it("compareToBaseline：吞吐类高于基线 → 不判回归", () => {
    const { regressions } = compareToBaseline(
      { scrollFps: 58 },
      { scrollFps: 30 },
      0.3,
    );
    expect(regressions).toHaveLength(0);
  });

  it("renderReport：包含全部指标 key，且回归项标注 RED", () => {
    const metrics: PerfMetrics = { initialRenderMs: 3000, scrollFps: 20, searchFilterMs: 100 };
    const baseline: PerfMetrics = { initialRenderMs: 2000, scrollFps: 30, searchFilterMs: 500 };
    const { regressions } = compareToBaseline(metrics, baseline, 0.3);
    const report = renderReport(metrics, baseline, regressions, { marginRatio: 0.3 });
    expect(report).toContain("initialRenderMs");
    expect(report).toContain("scrollFps");
    expect(report).toContain("searchFilterMs");
    expect(report).toContain("回归");
    // ANSI 红
    expect(report).toContain("\u001b[31m");
    // 无回归报告不出现 RED
    const ok = renderReport(
      { initialRenderMs: 100, scrollFps: 55, searchFilterMs: 50 },
      baseline,
      [],
      { marginRatio: 0.3 },
    );
    expect(ok).toContain("回归：无");
  });

  it("saveBaseline → loadBaseline 回读一致（round-trip，uses tmp file path）", () => {
    const io = memoryIo();
    const filePath = "C:/tmp/perf/perf-baseline.json";
    const metrics: PerfMetrics = { initialRenderMs: 100, scrollFps: 55, searchFilterMs: 0 };
    saveBaseline(metrics, filePath, io);
    // 整体回读
    const loaded = loadBaseline(filePath, io);
    expect(loaded).toEqual({ initialRenderMs: 100, scrollFps: 55, searchFilterMs: 0 });
    // 落盘内容是格式化 JSON
    expect(io.files[filePath]).toContain('"initialRenderMs": 100');
  });
});