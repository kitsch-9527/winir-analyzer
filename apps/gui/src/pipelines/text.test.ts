import { describe, it, expect, vi, beforeEach } from "vitest";
import { loadTextOperator, getTextMeta, loadTextLines, searchText, cancelSearch } from "./text";

// ── Mock Tauri invoke ──

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe("loadTextOperator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls operator_load_file with correct args", async () => {
    // 只装一次 invoke（loadTextOperator 只调 operator_load_file 一次）。
    // 注意：`vi.clearAllMocks()` **不清** `mockResolvedValueOnce` 队列（只清 calls/results），
    // 多排一个 once 会**泄漏给下一个测试**并改变其返回值——曾经这里多排了一个
    // operator_meta 形状的值，恰好被 getTextMeta 的下一个用例吃掉而"看起来通过"。
    mockInvoke.mockResolvedValueOnce({
      db_path: "text://session-123",
      total_records: 1000,
      render: "text-view",
      session_id: "session-123",
    });

    const result = await loadTextOperator("/tmp/report", "logs/app.log");

    expect(mockInvoke).toHaveBeenCalledWith("operator_load_file", {
      path: "logs/app.log",
      reportRoot: "/tmp/report",
    });
    expect(result.sessionId).toBe("session-123");
    expect(result.totalRecords).toBe(1000);
  });

  it("透传 source.encoding 为 operator_load_file 的 encoding 形参（EPI v2 §4.2）", async () => {
    mockInvoke.mockResolvedValueOnce({
      db_path: "text://session-gbk",
      total_records: 10,
      render: "text-view",
      session_id: "session-gbk",
    });

    await loadTextOperator("/tmp/report", "logs/gbk.log", "gbk");

    expect(mockInvoke).toHaveBeenCalledWith("operator_load_file", {
      path: "logs/gbk.log",
      reportRoot: "/tmp/report",
      encoding: "gbk",
    });
  });

  it("未声明 encoding 时不带该键（旧包兼容）", async () => {
    mockInvoke.mockResolvedValueOnce({
      db_path: "text://s",
      total_records: 1,
      render: "text-view",
      session_id: "s",
    });

    await loadTextOperator("/tmp/report", "a.log", null);

    expect(mockInvoke).toHaveBeenCalledWith("operator_load_file", {
      path: "a.log",
      reportRoot: "/tmp/report",
    });
  });
});

describe("getTextMeta", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls operator_meta and returns TextMeta-compatible shape", async () => {
    mockInvoke.mockResolvedValue({
      total_lines: 1000,
      total_bytes: 50000,
      encoding: "UTF-8",
    });

    const result = await getTextMeta("session-123");

    expect(mockInvoke).toHaveBeenCalledWith("operator_meta", {
      sessionId: "session-123",
    });
    expect(result.total_lines).toBe(1000n);
    expect(result.total_bytes).toBe(50000n);
    expect(result.encoding).toBe("UTF-8");
  });

  it("throws when meta not supported", async () => {
    mockInvoke.mockResolvedValue(null);

    await expect(getTextMeta("session-123")).rejects.toThrow("meta not supported");
  });
});

describe("loadTextLines", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls operator_query with correct args", async () => {
    mockInvoke.mockResolvedValue({
      columns: [{ name: "content", col_type: "string" }],
      rows: [["line 1"], ["line 2"]],
      total: 1000,
      offset: 0,
      limit: 100,
    });

    const result = await loadTextLines("session-123", 0, 100);

    expect(mockInvoke).toHaveBeenCalledWith("operator_query", {
      sessionId: "session-123",
      params: { offset: 0, limit: 100, sort: null, filter: null, search: null },
    });
    expect(result.lines).toEqual(["line 1", "line 2"]);
    expect(result.totalLines).toBe(1000);
  });
});

describe("searchText", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls operator_search with correct args", async () => {
    mockInvoke.mockResolvedValue({
      matches: [{ line: 5, col_start: 10, col_end: 15 }],
      total_matches: 1,
    });

    const result = await searchText("session-123", "error", true);

    expect(mockInvoke).toHaveBeenCalledWith("operator_search", {
      sessionId: "session-123",
      query: "error",
      options: { case_sensitive: true, encoding_override: null },
    });
    expect(result.matches[0].line).toBe(5n);
    expect(result.totalMatches).toBe(1n);
  });

  it("throws when search not supported", async () => {
    mockInvoke.mockResolvedValue(null);

    await expect(searchText("session-123", "test", false)).rejects.toThrow("search not supported");
  });
});

describe("cancelSearch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls operator_cancel_search with session ID", async () => {
    mockInvoke.mockResolvedValue(undefined);

    await cancelSearch("session-123");

    expect(mockInvoke).toHaveBeenCalledWith("operator_cancel_search", {
      sessionId: "session-123",
    });
  });
});
