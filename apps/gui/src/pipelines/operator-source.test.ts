import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  loadOperatorSource,
  createOperatorPageLoader,
  rowsToRecords,
} from "./operator-source";
import { loadCsvOperator } from "./csv";
import { loadJsonOperator } from "./json";

// ── Mock Tauri invoke ──

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const LOAD_RESULT = {
  db_path: "memory://sess-1",
  total_records: 42,
  render: "csv-table",
  session_id: "sess-1",
  normalized_db_path: null,
};

/** 装载调用 = operator_load_file + 表头探测 query(limit 0) 两次 invoke。 */
function mockLoadAndProbe(columns: { name: string; col_type: string }[]) {
  mockInvoke.mockResolvedValueOnce(LOAD_RESULT);
  mockInvoke.mockResolvedValueOnce({
    columns,
    rows: [],
    total: 42,
    offset: 0,
    limit: 0,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadOperatorSource", () => {
  it("先 load 再 limit-0 表头探测，返回会话句柄", async () => {
    mockLoadAndProbe([
      { name: "Name", col_type: "String" },
      { name: "PID", col_type: "Integer" },
    ]);

    const result = await loadOperatorSource("/tmp/report", "system/procList.csv");

    expect(mockInvoke).toHaveBeenNthCalledWith(1, "operator_load_file", {
      path: "system/procList.csv",
      reportRoot: "/tmp/report",
    });
    expect(mockInvoke).toHaveBeenNthCalledWith(2, "operator_query", {
      sessionId: "sess-1",
      params: { offset: 0, limit: 0, sort: null, filter: null, search: null },
    });
    expect(result).toEqual({
      sessionId: "sess-1",
      totalRecords: 42,
      headers: [
        { name: "Name", col_type: "String" },
        { name: "PID", col_type: "Integer" },
      ],
    });
  });

  it("缺省透传算子推断的列类型", async () => {
    mockLoadAndProbe([{ name: "uptime", col_type: "Number" }]);

    const result = await loadOperatorSource("/tmp/report", "system/sysinfo.json");

    expect(result.headers[0].col_type).toBe("Number");
  });

  it("colType 选项可归一列类型", async () => {
    mockLoadAndProbe([{ name: "PID", col_type: "Integer" }]);

    const result = await loadOperatorSource("/tmp/report", "a.csv", {
      colType: () => "String",
    });

    expect(result.headers[0].col_type).toBe("String");
  });

  it("显式 module 时透传给 operator_load_file", async () => {
    mockLoadAndProbe([{ name: "event", col_type: "String" }]);

    await loadOperatorSource("/tmp/report", "event/analysis.db", { module: "evtx-analysis" });

    expect(mockInvoke).toHaveBeenNthCalledWith(1, "operator_load_file", {
      path: "event/analysis.db",
      reportRoot: "/tmp/report",
      module: "evtx-analysis",
    });
  });
});

describe("csv / json 管线口径（薄壳仍保持各自语义）", () => {
  it("loadCsvOperator 把列类型一律归为 String", async () => {
    mockLoadAndProbe([{ name: "PID", col_type: "Integer" }]);

    const result = await loadCsvOperator("/tmp/report", "a.csv");

    expect(result.headers).toEqual([{ name: "PID", col_type: "String" }]);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, "operator_load_file", {
      path: "a.csv",
      reportRoot: "/tmp/report",
    });
  });

  it("loadJsonOperator 透传算子列类型", async () => {
    mockLoadAndProbe([{ name: "uptime", col_type: "Number" }]);

    const result = await loadJsonOperator("/tmp/report", "a.json");

    expect(result.headers).toEqual([{ name: "uptime", col_type: "Number" }]);
  });
});

describe("createOperatorPageLoader", () => {
  const headers = [
    { name: "Name", col_type: "String" as const },
    { name: "PID", col_type: "String" as const },
  ];

  beforeEach(() => {
    mockInvoke.mockResolvedValue({
      columns: [],
      rows: [
        ["chrome.exe", 1234],
        [null, undefined],
      ],
      total: 900,
      offset: 0,
      limit: 100,
    });
  });

  it("无排序时 sort=null，search 为空时传 null", async () => {
    const loader = createOperatorPageLoader({ sessionId: "sess-1", headers });

    const page = await loader(0, 100, [], [], undefined);

    expect(mockInvoke).toHaveBeenCalledWith("operator_query", {
      sessionId: "sess-1",
      params: { offset: 0, limit: 100, sort: null, filter: null, search: null },
    });
    expect(page.total).toBe(900);
  });

  it("排序取首列，全局搜索透传算子", async () => {
    const loader = createOperatorPageLoader({ sessionId: "sess-1", headers });

    await loader(200, 50, [{ column: "PID", direction: "desc" }], [], "chrome");

    expect(mockInvoke).toHaveBeenCalledWith("operator_query", {
      sessionId: "sess-1",
      params: {
        offset: 200,
        limit: 50,
        sort: { field: "PID", order: "desc" },
        filter: null,
        search: "chrome",
      },
    });
  });

  it("位置化行按列名映射为记录，null / undefined → 空串", async () => {
    const loader = createOperatorPageLoader({ sessionId: "sess-1", headers });

    const page = await loader(0, 100, [], [], undefined);

    expect(page.rows).toEqual([
      { Name: "chrome.exe", PID: "1234" },
      { Name: "", PID: "" },
    ]);
  });
});

describe("rowsToRecords", () => {
  it("缺列不崩、多余列忽略", () => {
    const records = rowsToRecords(
      [["only-name"]],
      [
        { name: "Name", col_type: "String" },
        { name: "PID", col_type: "String" },
      ],
    );

    expect(records).toEqual([{ Name: "only-name", PID: "" }]);
  });
});
