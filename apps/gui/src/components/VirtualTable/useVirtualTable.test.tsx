// ── useVirtualTable 显示全部回归测试 ──
// 修复：CSV 数据的「无限滚动 / 分页」tab 之前用 pageSize=500 分页，
// 只加载当前滚动窗口那一页，>500 的行 getRow 返回 null → 「卡在 500 行」。
// 现在 CSV tab 传 PAGE_SIZE_ALL_ROWS，整份数据装入 page 0，任意下标可命中。
//
// ── 重载契约 deepening ──
// 恒等式不再承载重载：loadPage 身份变化不再触发重查（循环结构性不可能），
// 重载改由 reloadDeps 元素身份 / reload() / 内部表格状态显式驱动。

import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  useVirtualTable,
  PAGE_SIZE_ALL_ROWS,
  type PageLoader,
  type PageResult,
} from "./useVirtualTable";

const COLS: ColumnDef<Record<string, string>>[] = [
  { id: "c", accessorKey: "c", header: "c" },
];

/** 模拟 CSV tab 的 loadPage：对全量内存行按 offset/limit 切片 */
function makeLoader(rows: string[][]) {
  const loadPage: PageLoader = async (offset: number, limit: number) => {
    const slice = rows.slice(offset, offset + limit);
    return { rows: slice.map((r) => ({ c: String(r[0]) })), total: rows.length };
  };
  return loadPage;
}

describe("useVirtualTable 显示全部", () => {
  it("PAGE_SIZE_ALL_ROWS 下 >500 行的 getRow 也能命中（不再卡在 500）", async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => [`row-${i}`]);
    const loadPage = makeLoader(rows); // 稳定引用，避免 useVirtualTable 的 refresh effect 反复触发
    const { result } = renderHook(() =>
      useVirtualTable(COLS, loadPage, { pageSize: PAGE_SIZE_ALL_ROWS }),
    );

    await waitFor(() => expect(result.current.totalRows).toBe(1200));

    // 分页 500 的旧行为：getRow(500) 属于第 1 页，未加载 → null
    // 显示全部后：第 0 页含整份数据，任意行可命中
    expect(result.current.getRow(0)?.c).toBe("row-0");
    expect(result.current.getRow(499)?.c).toBe("row-499");
    expect(result.current.getRow(500)?.c).toBe("row-500");
    expect(result.current.getRow(1199)?.c).toBe("row-1199");
  });

  it("整份数据装入单页后 totalRows 正确", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => [`r${i}`]);
    const loadPage = makeLoader(rows);
    const { result } = renderHook(() =>
      useVirtualTable(COLS, loadPage, { pageSize: PAGE_SIZE_ALL_ROWS }),
    );
    await waitFor(() => expect(result.current.totalRows).toBe(70));
    expect(result.current.getRow(69)?.c).toBe("r69");
  });
});

describe("useVirtualTable 重载契约（deepening: reloadDeps + reload）", () => {
  it("公共接口收缩：loadPage/refresh 不再是公共成员，新增 reload()", async () => {
    const loadPage = makeLoader([["a"], ["b"]]);
    const { result } = renderHook(() =>
      useVirtualTable(COLS, loadPage, { pageSize: PAGE_SIZE_ALL_ROWS }),
    );
    await waitFor(() => expect(result.current.totalRows).toBe(2));

    // 恒等式不再承载重载：这两个曾经的公共命令成员是死成员（全仓零调用方）
    expect((result.current as { loadPage?: unknown }).loadPage).toBeUndefined();
    expect((result.current as { refresh?: unknown }).refresh).toBeUndefined();
    // 命令式重载 / 错误重试入口
    expect(typeof result.current.reload).toBe("function");
  });

  it("loadPage 身份每渲染重建也只触发一次首查（old 结构下会无限循环 OOM）", async () => {
    // 该测试专门构造身份抖动 → dev 护栏会如实告警；静音以保持输出干净
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls: number[] = [];
    // 每次渲染都重建 loadPage 身份 —— 模拟「内联箭头 / data?.headers ?? [] 恶疾」
    const { result, rerender } = renderHook(
      ({ n }: { n: number }) => {
        void n; // rerender 触发载荷：身份漂移来自每次新箭头，本身不用
        const churningLoadPage: PageLoader = async (offset: number) => {
          calls.push(offset);
          return { rows: [], total: 0 };
        };
        return useVirtualTable(COLS, churningLoadPage);
      },
      { initialProps: { n: 0 } },
    );
    await waitFor(() => expect(calls.length).toBe(1));

    rerender({ n: 1 }); // 身份又变
    rerender({ n: 2 });
    await waitFor(() => expect(result.current.totalRows).toBe(0));

    // 重载已与 loadPage 身份解耦：只有 mount 首查，连续重渲染不新增查询
    expect(calls.length).toBe(1);
  });

  it("reloadDeps 元素身份变化 → 恰好一次重查", async () => {
    const calls: number[] = [];
    const loadPage: PageLoader = async (offset: number) => {
      calls.push(offset);
      return { rows: [], total: 0 };
    };
    const dataA = { v: 1 };
    const dataB = { v: 2 };
    const { rerender } = renderHook(
      ({ deps }: { deps: unknown[] }) => useVirtualTable(COLS, loadPage, { reloadDeps: deps }),
      { initialProps: { deps: [dataA] } },
    );
    await waitFor(() => expect(calls.length).toBe(1));

    rerender({ deps: [dataB] }); // 数据到达 → 重查一次
    await waitFor(() => expect(calls.length).toBe(2));

    rerender({ deps: [dataB] }); // 同元素再来 → 不重查
    await waitFor(() => expect(calls.length).toBe(2));
  });

  it("同元素新数组包 reloadDeps → 不重查（spread 只按元素身份比较）", async () => {
    const calls: number[] = [];
    const loadPage: PageLoader = async (offset: number) => {
      calls.push(offset);
      return { rows: [], total: 0 };
    };
    const element = { v: 1 };
    const { rerender } = renderHook(
      ({ deps }: { deps: unknown[] }) => useVirtualTable(COLS, loadPage, { reloadDeps: deps }),
      { initialProps: { deps: [element] } },
    );
    await waitFor(() => expect(calls.length).toBe(1));

    rerender({ deps: [element] }); // 新数组包同一元素
    rerender({ deps: [element] });
    await waitFor(() => expect(calls.length).toBe(1));
  });

  it("内部表格状态变化仍触发重查（行为 1 保留）", async () => {
    const calls: number[] = [];
    const loadPage: PageLoader = async (offset: number) => {
      calls.push(offset);
      return { rows: [], total: 0 };
    };
    const { result } = renderHook(() => useVirtualTable(COLS, loadPage));
    await waitFor(() => expect(calls.length).toBe(1));

    act(() => {
      result.current.table.setSorting([{ id: "c", desc: false }]);
    });
    await waitFor(() => expect(calls.length).toBe(2));
  });

  it("reload() 命令式重载且身份恒定（错误重试入口）", async () => {
    const calls: number[] = [];
    const loadPage: PageLoader = async (offset: number) => {
      calls.push(offset);
      return { rows: [], total: 0 };
    };
    const { result, rerender } = renderHook(() => useVirtualTable(COLS, loadPage));
    await waitFor(() => expect(calls.length).toBe(1));
    const reloadA = result.current.reload;

    act(() => result.current.reload());
    await waitFor(() => expect(calls.length).toBe(2));

    rerender(); // 触发重渲染 → reload 身份保持恒定
    expect(result.current.reload).toBe(reloadA);
  });

  it("滚动重渲染不重跑列类型/唯一值 memo（列签名稳定化）", async () => {
    const loadPage = makeLoader([["a"], ["b"], ["c"]]);
    const { result } = renderHook(() =>
      useVirtualTable(COLS, loadPage, { pageSize: PAGE_SIZE_ALL_ROWS }),
    );
    await waitFor(() => expect(result.current.totalRows).toBe(3));
    const ctRef = result.current.columnTypes;
    const fuvRef = result.current.fullUniqueValues;

    act(() => result.current.setScrollTop(2000));
    await waitFor(() => expect(result.current.scrollTop).toBe(2000));

    // 旧实现：getAllLeafColumns() 每次返回新数组作 memo 依赖 → 每次渲染重扫全量页
    expect(result.current.columnTypes).toBe(ctRef);
    expect(result.current.fullUniqueValues).toBe(fuvRef);
  });

  it("刷新纪元：滚动背填的陈旧分页在刷新后不落进缓存（last-epoch-wins）", async () => {
    const pageSize = 100;
    const TOTAL = 1000;
    let pageOneResolver: ((v: PageResult) => void) | undefined;
    const loadPage: PageLoader = (offset) => {
      const idx = Math.floor(offset / pageSize);
      if (idx === 1 && !pageOneResolver) {
        // 第一次 page 1 请求：挂起留出竞态窗口，稍后以陈旧数据解析
        return new Promise<PageResult>((resolve) => { pageOneResolver = resolve; });
      }
      return Promise.resolve({
        rows: Array.from({ length: pageSize }, (_, i) => ({ c: `r${offset + i}` })),
        total: TOTAL,
      });
    };
    const { result } = renderHook(() =>
      useVirtualTable(COLS, loadPage, { pageSize }),
    );
    await waitFor(() => expect(result.current.totalRows).toBe(TOTAL));

    // 滚出第一页 → 滚动背填请求 page 1（在途）
    act(() => result.current.setScrollTop(pageSize * 28));
    await waitFor(() => expect(pageOneResolver).toBeDefined());

    // 刷新（新纪元）→ 清缓存并重载 page 0
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.getRow(0)?.c).toBe("r0"));

    // 陈旧 page 1 此刻才解析 → 应被纪元守卫丢弃
    pageOneResolver!({ rows: [{ c: "stale" }], total: TOTAL });
    await waitFor(() => expect(result.current.getRow(101)).toBeNull());
    expect(result.current.getRow(100)).toBeNull();
    expect(result.current.getRow(199)).toBeNull();
  });

  it("dev 护栏：loadPage 身份漂移且无重载 → 告警（提醒加入 reloadDeps）", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { rerender } = renderHook(
      ({ n, churn }: { n: number; churn: boolean }) => {
        // mount 期身份稳定（避免 refresh 自身引发重渲而误报）；churn 后每渲染新建身份
        const key = churn ? n : null;
        const loadPage = useMemo<PageLoader>(
          () => async () => ({ rows: [{ c: String(key ?? 0) }], total: 1 }),
          [key],
        );
        return useVirtualTable(COLS, loadPage);
      },
      { initialProps: { n: 0, churn: false } },
    );
    await waitFor(() => expect(warnSpy).not.toHaveBeenCalled());

    rerender({ n: 1, churn: true }); // 身份变 + 无重载 → 告警
    rerender({ n: 2, churn: true });
    await waitFor(() => {
      expect(
        warnSpy.mock.calls.some((c) => String(c[0]).includes("[useVirtualTable]")),
      ).toBe(true);
    });

    warnSpy.mockRestore();
  });
});