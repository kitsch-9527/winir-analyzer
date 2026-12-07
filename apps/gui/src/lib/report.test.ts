import { describe, expect, test } from "vitest";
import {
  type Report,
  type ReportSource,
} from "./report";

// ── Sample data ──

const sampleSources: ReportSource[] = [
  {
    path: "system/sysinfo.json",
    module: "system-info",
    label: "系统信息",
    render: "json-table",
    badge: 0,
    duration: 0.0027,
    summary: null,
    error: null,
  },
  {
    path: "system/procList.csv",
    module: "process-tree",
    label: "进程列表",
    render: "csv-table",
    badge: 0,
    duration: 1.3346,
    summary: "643 processes",
    error: null,
  },
  {
    path: "system/netports.csv",
    module: "net-ports",
    label: "端口占用",
    render: "csv-table",
    badge: 0,
    duration: 0.0316,
    summary: null,
    error: null,
  },
  {
    path: "event/System.evtx",
    module: "event-log",
    label: "事件日志",
    render: "evtx-view",
    badge: 0,
    duration: 0.0272,
    summary: null,
    error: null,
  },
  {
    path: "event/Application.evtx",
    module: "event-log",
    label: "事件日志",
    render: "evtx-view",
    badge: 0,
    duration: 0.0283,
    summary: null,
    error: null,
  },
  {
    path: "event/Security.evtx",
    module: "event-log",
    label: "事件日志",
    render: "evtx-view",
    badge: 0,
    duration: 0.0360,
    summary: null,
    error: null,
  },
];

// ── Report type structure ──

describe("Report type", () => {
  test("can be constructed with valid JSON", () => {
    const report: Report = {
      config_name: "base-windows",
      time: "2026-06-23T11:21:50+08:00",
      total_seconds: 5.456,
      error: null,
      summary: { total: 8, passed: 8, failed: 0, skipped: 0 },
      sources: sampleSources,
      variables: { baseDir: "base", max_days: 15 },
    };
    expect(report.config_name).toBe("base-windows");
    expect(report.summary.total).toBe(8);
    expect(report.sources).toHaveLength(6);
    expect(report.variables.max_days).toBe(15);
  });

  test("can have optional error field", () => {
    const report: Report = {
      config_name: "test",
      time: "2026-01-01T00:00:00Z",
      total_seconds: 1.0,
      error: "something failed",
      summary: { total: 5, passed: 3, failed: 2, skipped: 0 },
      sources: [],
      variables: {},
    };
    expect(report.error).toBe("something failed");
  });

  test("can have ReportSource with optional fields", () => {
    const source: ReportSource = {
      path: "test.err",
      module: "test",
      label: "错误模块",
      render: "text-view",
      badge: 1,
      duration: 0.5,
      error: "采集失败",
      summary: null,
    };
    expect(source.error).toBe("采集失败");
    expect(source.summary).toBeNull();
  });
});
