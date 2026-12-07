import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  headersToColumns,
  useOperatorTableSource,
  type OperatorSourceHandle,
} from "./table-adapter";
import type { PageLoader } from "~/components/VirtualTable";

// ── fixtures ──

const HEADERS = [
  { name: "Name", col_type: "String" as const },
  { name: "PID", col_type: "String" as const },
];

const LOADED: OperatorSourceHandle = {
  sessionId: "sess-1",
  totalRecords: 7,
  headers: HEADERS,
};

const okLoader = (): Promise<OperatorSourceHandle> => Promise.resolve(LOADED);
const failLoader = (): Promise<OperatorSourceHandle> =>
  Promise.reject(new Error("算子装载失败"));

let pageLoader: PageLoader;

beforeEach(() => {
  pageLoader = vi.fn(async () => ({ rows: [], total: 0 }));
});

// ── headersToColumns ──

describe("headersToColumns", () => {
  it("默认列宽 130，并给出 min/max/排序开关", () => {
    const columns = headersToColumns(HEADERS);

    expect(columns).toEqual([
      {
        id: "Name",
        accessorKey: "Name",
        header: "Name",
        size: 130,
        minSize: 60,
        maxSize: 600,
        enableSorting: true,
      },
      {
        id: "PID",
        accessorKey: "PID",
        header: "PID",
        size: 130,
        minSize: 60,
        maxSize: 600,
        enableSorting: true,
      },
    ]);
  });

  it("sizeOverrides 覆盖默认列宽，未覆盖者用 defaultSize", () => {
    const columns = headersToColumns(HEADERS, {
      defaultSize: 110,
      sizeOverrides: { PID: 400 },
    });

    expect(columns.map((c) => c.size)).toEqual([110, 400]);
  });
});

// ── useOperatorTableSource ──

describe("useOperatorTableSource", () => {
  it("初始态：loading 为真、无会话，pageLoader 返回空页且不调用工厂", async () => {
    const factory = vi.fn(() => pageLoader);
    const { result } = renderHook(() =>
      useOperatorTableSource(okLoader, factory, "/tmp/report", "a.csv"),
    );

    expect(result.current.loading).toBe(true);
    expect(result.current.sessionId).toBeNull();
    expect(result.current.headers).toEqual([]);
    expect(result.current.totalRecords).toBe(0);
    expect(result.current.error).toBeNull();
    expect(await result.current.pageLoader(0, 10, [], [])).toEqual({
      rows: [],
      total: 0,
    });
    expect(factory).not.toHaveBeenCalled();
  });

  it("装载成功后四态就绪，pageLoader 由工厂按会话构造", async () => {
    const factory = vi.fn(() => pageLoader);
    const { result } = renderHook(() =>
      useOperatorTableSource(okLoader, factory, "/tmp/report", "a.csv"),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.sessionId).toBe("sess-1");
    expect(result.current.headers).toBe(HEADERS);
    expect(result.current.totalRecords).toBe(7);
    expect(result.current.error).toBeNull();
    expect(factory).toHaveBeenCalledWith({ sessionId: "sess-1", headers: HEADERS });
    expect(result.current.pageLoader).toBe(pageLoader);
  });

  it("装载失败：error 为错误消息，会话保持空", async () => {
    const factory = vi.fn(() => pageLoader);
    const { result } = renderHook(() =>
      useOperatorTableSource(failLoader, factory, "/tmp/report", "a.csv"),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe("算子装载失败");
    expect(result.current.sessionId).toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });

  it("抛出非 Error 时回落到兜底文案", async () => {
    const loader = () => Promise.reject("string-failure");
    const factory = vi.fn(() => pageLoader);
    const { result } = renderHook(() =>
      useOperatorTableSource(loader, factory, "/tmp/report", "a.csv"),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe("加载数据失败");
  });
});
