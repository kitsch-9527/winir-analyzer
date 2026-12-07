// ── SqlitePage 测试 ──

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SqlitePageRenderer, applyDisplay, applyDecode, isNumericSqliteType, highlightText, HighlightText, presentCell, timestampLines, hintLabel, hintNote } from "./index";
import type { SqliteCell } from "~/lib/generated/SqliteCell";
// 三端共用夹具（设计稿 D8）：Rust 与前端吃同一份形态清单。
import forms from "../../../../../tests/fixtures/sqlite/forms.json";

/**
 * 夹具是 **JSON**：`byte_len` 只能是 `number`，而 ts-rs 把 Rust 的 i64 映射成 `bigint`
 * （同一原因见 renderer 里 JSON.stringify 的 bigint 降级注释）。故期望值按 JSON 形态建模，
 * 只对齐真正被读到的字段——presentCell 只读 display / hints。
 */
interface FormExpect {
  storage: string;
  form: string;
  display: string;
  hints: string[];
  byte_len: number;
  raw_truncated: boolean;
}
interface FormCase {
  input: Record<string, unknown>;
  expect: FormExpect;
}
const FORM_CASES: readonly FormCase[] = forms.cases;

/** 一个最简 SqliteCell：判定链在 Rust 侧，前端只消费（storage/form/display/hints）。 */
function makeCell(display: string, storage = "text", hints: string[] = []): SqliteCell {
  return {
    storage,
    form: storage,
    display,
    hints,
    byte_len: 0n,
    raw_hex: null,
    raw_truncated: false,
  };
}

// ── Mocks ──

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

function setupResizeObserver() {
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
}

const MOCK_COLUMNS = ["id", "name", "score"];
const MOCK_COLUMN_TYPES = ["INTEGER", "TEXT", "REAL"];

/** 渲染器契约：只吃宿主传入的 { source, reportRoot }（无自带选文件/返回）。 */
function makeSource(path: string) {
  return {
    path, module: "sqlite", label: "SQLite 数据库", render: "sqlite-view",
    badge: 0, duration: 0, summary: null, error: null,
  };
}

/** 默认 path 为空 → 不触发 IO；需要真实加载的用例显式给 path。 */
function renderPage(path = "", reportRoot = "/report") {
  return render(<SqlitePageRenderer source={makeSource(path)} reportRoot={reportRoot} />);
}

function makeRows(n: number) {
  return Array.from({ length: n }, (_, i) => [
    makeCell(String(i + 1), "integer"),
    makeCell(`item_${i + 1}`),
    makeCell(String(Math.round(Math.random() * 100)), "real"),
  ]);
}

beforeEach(() => {
  cleanup();
  setupResizeObserver();
  mockInvoke.mockReset();
  // 默认空库；单条用例可整体覆盖（如集成测试返回真实表/行）。
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "load_sqlite_db") return Promise.resolve([]);
    if (cmd === "load_sqlite_db_info")
      return Promise.resolve({
        encoding: "UTF-8", page_size: 4096, page_count: 10, freelist_count: 1,
        journal_mode: "delete", user_version: 0, application_id: 0,
      });
    if (cmd === "load_sqlite_column_stats") return Promise.resolve([]);
    if (cmd === "query_sqlite_table_paginated")
      return Promise.resolve({ columns: [], column_types: [], rows: [], total: 0 });
    return Promise.reject(new Error("unexpected: " + cmd));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ── Tests ──

describe("SqlitePage", () => {
  it("不自带选文件按钮与返回箭头（外壳归宿主：工具区脚手架 / 数据页工具栏）", () => {
    renderPage();
    expect(screen.queryByText("选择 DB 文件")).toBeNull();
    expect(screen.queryByLabelText("返回")).toBeNull();
  });

  it("数据库绝对路径由 { reportRoot, source.path } 派生", async () => {
    renderPage("Sysdiag/db/applog.db", "/report/out");
    expect(screen.getByText("/report/out/Sysdiag/db/applog.db")).toBeTruthy();
    // 让 effect 的 invoke 收尾，避免 act 警告
    await waitFor(() => expect(screen.getByText("无用户表")).toBeTruthy());
  });

  it("shows table list and query toolbar button", () => {
    renderPage();
    expect(screen.getByText("表")).toBeTruthy();
    expect(screen.getByText("查询")).toBeTruthy();
  });

  it("shows SQL query panel after clicking 查询 button", () => {
    renderPage();
    // Panel should be hidden initially
    expect(
      screen.queryByPlaceholderText("SELECT * FROM table_name LIMIT 100"),
    ).toBeNull();
    // Click the query toggle button
    const btns = screen.getAllByRole("button");
    const queryBtn = btns.find((b) => b.textContent?.includes("查询"))!;
    fireEvent.click(queryBtn);
    const textarea = screen.getByPlaceholderText(
      "SELECT * FROM table_name LIMIT 100",
    );
    expect(textarea).toBeTruthy();
  });

  it("renders an Execute button inside query panel", () => {
    renderPage();
    const btns = screen.getAllByRole("button");
    const queryBtn = btns.find((b) => b.textContent?.includes("查询"))!;
    fireEvent.click(queryBtn);
    expect(screen.getByText("执行")).toBeTruthy();
  });

  it("source.path 为空时提示未提供路径", () => {
    renderPage();
    expect(screen.getByText("未提供数据库路径")).toBeTruthy();
  });

  it("shows placeholder when database is selected but no table clicked", () => {
    renderPage();
    expect(screen.getByText("请选择一个表")).toBeTruthy();
  });

  it("has disabled execute button when no database loaded", () => {
    renderPage();
    const btns = screen.getAllByRole("button");
    const queryBtn = btns.find((b) => b.textContent?.includes("查询"))!;
    fireEvent.click(queryBtn);
    const executeBtn = screen.getByText("执行");
    expect(executeBtn.closest("button")).toBeDisabled();
  });

  it("query toggle button is a button element", () => {
    renderPage();
    expect(screen.getByRole("button", { name: /查询/ })).toBeTruthy();
  });

  // ── 集成测试：排序后 wheel 仍然有效 ──

  it("handleSort triggers loading state without breaking wheel handler", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "load_sqlite_db") {
        return Promise.resolve([
          { name: "test_table", columns: [
            { name: "id", col_type: "INTEGER", not_null: false, pk: true },
            { name: "name", col_type: "TEXT", not_null: false, pk: false },
            { name: "score", col_type: "REAL", not_null: false, pk: false },
          ], row_count: 200 },
        ]);
      }
      if (cmd === "query_sqlite_table_paginated") {
        return Promise.resolve({
          columns: MOCK_COLUMNS,
          column_types: MOCK_COLUMN_TYPES,
          rows: makeRows(100),
          total: 200,
        });
      }
      if (cmd === "load_sqlite_db_info")
        return Promise.resolve({
          encoding: "UTF-8", page_size: 4096, page_count: 50, freelist_count: 0,
          journal_mode: "delete", user_version: 0, application_id: 0,
        });
      if (cmd === "load_sqlite_column_stats")
        return Promise.resolve([{ column: "id", counts: [["integer", 200]] }]);
      return Promise.reject(new Error("unexpected: " + cmd));
    });

    renderPage("test.db", "/report/out");

    // 宿主给了 source → 自动加载（渲染器不再有自带的选文件按钮）
    await waitFor(() => expect(screen.getByText("test_table")).toBeTruthy());
    expect(mockInvoke).toHaveBeenCalledWith("load_sqlite_db", { dbPath: "/report/out/test.db" });

    // 点击表名加载数据
    fireEvent.click(screen.getByText("test_table"));

    // 等待表格渲染出数据
    await waitFor(() => {
      const rows = screen.getAllByText(/item_/);
      expect(rows.length).toBeGreaterThan(0);
    }, { timeout: 3000 });

    // 此时 scroll 容器应该已挂载
    const scrollContainer = document.querySelector("[class*='overflow-x-auto']") as HTMLElement;
    expect(scrollContainer).toBeTruthy();
    expect(scrollContainer.className).toContain("overflow-y-hidden");

    // 发送 wheel 事件 → 更新 scrollTop（ref 方式可能失效）
    fireEvent.wheel(scrollContainer, { deltaY: 500 });
    await new Promise((r) => requestAnimationFrame(r));

    // 验证 wrapper 偏移（scrollTop 已更新）
    await vi.waitFor(() => {
      const wrapper = scrollContainer.querySelector("[style*='translateY']") as HTMLElement | null;
      if (wrapper) {
        expect(wrapper.style.transform).not.toBe("");
      }
    }, { timeout: 3000 });

    // 触发排序（点击列头排序按钮）
    const sortButtons = screen.getAllByRole("button").filter(
      (b) => b.textContent?.includes("id") && b.querySelector("[class*='lucide']"),
    );
    if (sortButtons.length > 0) fireEvent.click(sortButtons[0]);

    // 等待排序完成（loading → spinner → 数据重载）
    await waitFor(() => {
      const rows = screen.getAllByText(/item_/);
      expect(rows.length).toBeGreaterThan(0);
    }, { timeout: 5000 });

    // 再次发送 wheel 事件
    const scrollContainer2 = document.querySelector("[class*='overflow-x-auto']") as HTMLElement;
    expect(scrollContainer2).toBeTruthy();

    const wheelEvent = new WheelEvent("wheel", {
      deltaY: 500,
      bubbles: true,
      cancelable: true,
    });
    scrollContainer2.dispatchEvent(wheelEvent);
    await new Promise((r) => requestAnimationFrame(r));

    // 验证 wheel 仍然有效（ref 方式：如果没重新绑定就会永远停在 0）
    await vi.waitFor(() => {
      const wrapper = scrollContainer2.querySelector("[style*='translateY']") as HTMLElement | null;
      if (wrapper) {
        expect(wrapper.style.transform).not.toBe("translateY(0px)");
        expect(wrapper.style.transform).not.toBe("");
      }
    }, { timeout: 2000 });
  });
});

// ── Format conversion tests ──

describe("timestamp formatting", () => {
  it("converts Unix seconds to yyyy-MM-dd HH:mm:ss", () => {
    const result = applyDisplay("1699000000", "timestamp");
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/);
  });

  it("converts Unix milliseconds to yyyy-MM-dd HH:mm:ss", () => {
    const result = applyDisplay("1699000000123", "timestamp");
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/);
  });

  it("converts Windows FILETIME to yyyy-MM-dd HH:mm:ss", () => {
    // 132839319928536163 → 2021-12-14 ~02:26
    const result = applyDisplay("132839319928536163", "timestamp");
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/);
    expect(result).toMatch(/^2021-/);
  });

  it("shows error for non-numeric input", () => {
    const result = applyDisplay("hello", "timestamp");
    expect(result).toContain("不是数字");
  });

  it("shows hint for out-of-range numbers", () => {
    const result = applyDisplay("123", "timestamp");
    // 旧实现把 1e5..1e9 当秒，会把 netflow/startpos=27133398 渲染成 1970-11-12。
    expect(result).toContain("不在已知时间戳值域");
  });

  it("preserves raw value in error output", () => {
    const result = applyDisplay("hello", "timestamp");
    expect(result).toMatch(/^hello/);
  });
});

// ── 三端共用夹具：单元格呈现契约（设计稿 D6 / D8 / D9）──

describe("forms.json → 单元格呈现契约", () => {
  it("单元格文本 = display；只有时间类推测才带 ⏱", () => {
    expect(FORM_CASES.length).toBeGreaterThan(10);
    for (const c of FORM_CASES) {
      const p = presentCell(c.expect);
      expect(p.text).toBe(c.expect.display);
      const wantsMarker = c.expect.hints.some((h) => h === "unix-seconds" || h === "filetime");
      expect(p.marker !== null).toBe(wantsMarker);
      if (wantsMarker) expect(p.markerTitle).toMatch(/[+-]\d{2}:\d{2}$/);
    }
  });

  it("夹具覆盖了 hexdump 分支（真实 config.db 样本 0 次，§5 形态 6）", () => {
    expect(FORM_CASES.some((c) => c.expect.form === "hexdump")).toBe(true);
    expect(FORM_CASES.some((c) => c.expect.raw_truncated)).toBe(true);
  });

  it("BLOB 的单元格文本不含 hex —— hex 只在详情面板（D9）", () => {
    for (const c of FORM_CASES.filter((x) => x.expect.storage === "blob")) {
      expect(c.expect.display).not.toMatch(/[0-9a-f]{2}( [0-9a-f]{2}){2}/);
    }
  });

  it("bool 推测带 0/1 读法说明；时间类推测没有内联说明", () => {
    expect(FORM_CASES.some((c) => c.expect.hints.includes("bool"))).toBe(true);
    expect(hintLabel("bool")).toBe("布尔开关（推测）");
    expect(hintNote("bool")).toMatch(/0 = false（关）、1 = true（开）/);
    expect(hintNote("unix-seconds")).toBeNull();
    expect(hintNote("filetime")).toBeNull();
    expect(hintNote("未知提示")).toBeNull();
  });
});

// ── 列时间戳开关（设计稿 §10）──

const CLOCK_LABEL = "把该列按时间戳显示";
const CLOCK_LABEL_ACTIVE = "取消该列的时间戳显示";

describe("表头时间戳开关", () => {
  function mockTable(cols: string[], types: string[], row: SqliteCell[]) {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "load_sqlite_db")
        return Promise.resolve([
          { name: "T", columns: cols.map((c, i) => ({ name: c, col_type: types[i], not_null: false, pk: false })), row_count: 1 },
        ]);
      if (cmd === "load_sqlite_db_info")
        return Promise.resolve({
          encoding: "UTF-8", page_size: 4096, page_count: 1, freelist_count: 0,
          journal_mode: "delete", user_version: 0, application_id: 0,
        });
      if (cmd === "load_sqlite_column_stats") return Promise.resolve([]);
      if (cmd === "query_sqlite_table_paginated")
        return Promise.resolve({ columns: cols, column_types: types, rows: [row], total: 1 });
      return Promise.reject(new Error("unexpected: " + cmd));
    });
  }

  it("时钟按钮只出现在数值列（TEXT 列没有）", async () => {
    mockTable(["title", "create_ts"], ["TEXT", "INTEGER"], [makeCell("a"), makeCell("1789458343", "integer")]);
    renderPage("t.db", "/report");
    await waitFor(() => expect(screen.getAllByLabelText(CLOCK_LABEL)).toHaveLength(1));
  });

  it("开启后该列显示本机时间（带偏移后缀）", async () => {
    mockTable(["title", "create_ts"], ["TEXT", "INTEGER"], [makeCell("a"), makeCell("1789458343", "integer")]);
    renderPage("t.db", "/report");
    await waitFor(() => expect(screen.getAllByLabelText(CLOCK_LABEL)).toHaveLength(1));
    fireEvent.click(screen.getByLabelText(CLOCK_LABEL));
    await waitFor(() =>
      expect(screen.getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/)).toBeTruthy(),
    );
  });

  it("开启后按钮切到「取消」态并带 aria-pressed", async () => {
    mockTable(["title", "create_ts"], ["TEXT", "INTEGER"], [makeCell("a"), makeCell("1789458343", "integer")]);
    renderPage("t.db", "/report");
    await waitFor(() => expect(screen.getAllByLabelText(CLOCK_LABEL)).toHaveLength(1));
    fireEvent.click(screen.getByLabelText(CLOCK_LABEL));
    await waitFor(() => expect(screen.getByLabelText(CLOCK_LABEL_ACTIVE)).toBeTruthy());
    expect(screen.getByLabelText(CLOCK_LABEL_ACTIVE).getAttribute("aria-pressed")).toBe("true");
  });

  it("值域外显示 ? 而不是静默无效果", async () => {
    mockTable(["n"], ["INTEGER"], [makeCell("27133398", "integer")]);
    renderPage("t.db", "/report");
    await waitFor(() => expect(screen.getAllByLabelText(CLOCK_LABEL)).toHaveLength(1));
    fireEvent.click(screen.getByLabelText(CLOCK_LABEL));
    await waitFor(() => expect(screen.getByLabelText(/不在已知时间戳值域/)).toBeTruthy());
    expect(screen.getByText("27133398")).toBeTruthy();
  });

  it("timestampLines 给本机与 UTC 两行；值域外给错误", () => {
    const ok = timestampLines("1789458343");
    expect("local" in ok && ok.local).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/);
    expect("utc" in ok && ok.utc).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/);
    expect("error" in timestampLines("27133398")).toBe(true);
  });
});

describe("numeric sorting via SQLite types", () => {
  it("identifies INTEGER family as numeric", () => {
    expect(isNumericSqliteType("INTEGER")).toBe(true);
    expect(isNumericSqliteType("INT")).toBe(true);
    expect(isNumericSqliteType("BIGINT")).toBe(true);
    expect(isNumericSqliteType("SMALLINT")).toBe(true);
  });

  it("identifies REAL/FLOAT family as numeric", () => {
    expect(isNumericSqliteType("REAL")).toBe(true);
    expect(isNumericSqliteType("FLOAT")).toBe(true);
    expect(isNumericSqliteType("DOUBLE")).toBe(true);
    expect(isNumericSqliteType("NUMERIC")).toBe(true);
    expect(isNumericSqliteType("DECIMAL")).toBe(true);
  });

  it("identifies TEXT family as non-numeric", () => {
    expect(isNumericSqliteType("TEXT")).toBe(false);
    expect(isNumericSqliteType("VARCHAR")).toBe(false);
    expect(isNumericSqliteType("CHAR")).toBe(false);
    expect(isNumericSqliteType("CLOB")).toBe(false);
  });

  it("identifies BLOB as non-numeric", () => {
    expect(isNumericSqliteType("BLOB")).toBe(false);
  });

  it("handles unknown or empty types as non-numeric", () => {
    expect(isNumericSqliteType("")).toBe(false);
    expect(isNumericSqliteType("UNKNOWN")).toBe(false);
  });
});

describe("hex decode", () => {
  it("decodes space-separated hex to string", () => {
    const result = applyDecode("68 65 6c 6c 6f", "hex");
    expect(result).toBe("hello");
  });

  it("decodes compact hex to string", () => {
    const result = applyDecode("68656c6c6f", "hex");
    expect(result).toBe("hello");
  });
});

// ── Global search tests ──

describe("highlightText", () => {
  it("returns single non-match segment when search is empty", () => {
    const result = highlightText("hello world", "");
    expect(result).toEqual([{ text: "hello world", isMatch: false }]);
  });

  it("returns single non-match segment when search has no matches", () => {
    const result = highlightText("hello world", "xyz");
    expect(result).toEqual([{ text: "hello world", isMatch: false }]);
  });

  it("splits text into match/non-match segments", () => {
    const result = highlightText("hello world", "world");
    expect(result).toEqual([
      { text: "hello ", isMatch: false },
      { text: "world", isMatch: true },
    ]);
  });

  it("is case-insensitive", () => {
    const result = highlightText("Hello World", "world");
    expect(result).toEqual([
      { text: "Hello ", isMatch: false },
      { text: "World", isMatch: true },
    ]);
  });

  it("highlights multiple occurrences", () => {
    const result = highlightText("ab test cd test ef", "test");
    expect(result).toEqual([
      { text: "ab ", isMatch: false },
      { text: "test", isMatch: true },
      { text: " cd ", isMatch: false },
      { text: "test", isMatch: true },
      { text: " ef", isMatch: false },
    ]);
  });

  it("handles regex special characters in search", () => {
    const result = highlightText("price is $10.00", "$10.00");
    expect(result.length).toBeGreaterThanOrEqual(1);
    expect(result.some((s) => s.isMatch && s.text === "$10.00")).toBe(true);
  });
});

describe("HighlightText component", () => {
  it("renders plain text when no search term", () => {
    const { container } = render(<HighlightText text="hello" search="" />);
    expect(container.textContent).toBe("hello");
    expect(container.querySelectorAll("mark")).toHaveLength(0);
  });

  it("wraps matched parts in <mark>", () => {
    const { container } = render(<HighlightText text="hello world" search="world" />);
    expect(container.textContent).toBe("hello world");
    const marks = container.querySelectorAll("mark");
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe("world");
  });

  it("shows multiple marks for multiple matches", () => {
    const { container } = render(<HighlightText text="a test b test c" search="test" />);
    expect(container.querySelectorAll("mark")).toHaveLength(2);
  });
});
