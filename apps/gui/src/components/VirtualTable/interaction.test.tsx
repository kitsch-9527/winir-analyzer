// ── VirtualTable 交互稳定性测试（由 click-crash.test 降级移植）──
// 直接挂 VirtualTable（不再经 /verify 大杂烩页），验证点击/排序不白屏崩溃。

import { useMemo, useCallback } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { VirtualTable, type PageLoader } from "./index";

beforeEach(() => {
  cleanup();
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Demo({
  rows,
  isRowSelected,
}: {
  rows: Record<string, string>[];
  isRowSelected?: (row: Record<string, string>) => boolean;
}) {
  const columns = useMemo(
    () =>
      Object.keys(rows[0] ?? {}).map((h) => ({
        id: h,
        accessorKey: h,
        header: h,
        size: 100,
        minSize: 60,
        maxSize: 300,
        enableSorting: true,
      })),
    [rows],
  );
  const loadPage = useCallback<PageLoader>(
    async (offset, limit) => ({ rows: rows.slice(offset, offset + limit), total: rows.length }),
    [rows],
  );
  return (
    <VirtualTable columns={columns} loadPage={loadPage} pageSize={100} isRowSelected={isRowSelected} />
  );
}

function rows(list: string[][]) {
  const headers = list[0];
  return list.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}

describe("VirtualTable 交互稳定性", () => {
  it("renders data rows", async () => {
    render(<Demo rows={rows([["name", "city"], ["Alice", "NYC"], ["Bob", "LA"]])} />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());
    expect(screen.getByText("Bob")).toBeTruthy();
  });

  it("does not crash when clicking a data cell (row select)", async () => {
    render(<Demo rows={rows([["c1", "c2"], ["valA", "valB"], ["valC", "valD"]])} />);
    await waitFor(() => expect(screen.getByText("valA")).toBeTruthy());

    fireEvent.click(screen.getByText("valD"));

    expect(screen.getByText("valA")).toBeTruthy();
    expect(screen.getByText("valC")).toBeTruthy();
    expect(screen.getByText("valD")).toBeTruthy();
  });

  it("does not crash when clicking a column header to sort", async () => {
    render(<Demo rows={rows([["name", "age"], ["Alice", "30"], ["Bob", "25"], ["Charlie", "35"]])} />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    // 循环排序：asc → desc → none，数据应始终渲染
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByText("name"));
      await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());
      expect(screen.getByText("Charlie")).toBeTruthy();
    }
  });

  it("survives rapid cell clicks without crashing", async () => {
    render(<Demo rows={rows([["c1", "c2"], ["r1c1", "r1c2"], ["r2c1", "r2c2"], ["r3c1", "r3c2"]])} />);
    await waitFor(() => expect(screen.getByText("r1c1")).toBeTruthy());

    fireEvent.click(screen.getByText("r1c2"));
    fireEvent.click(screen.getByText("r2c1"));
    fireEvent.click(screen.getByText("r2c2"));

    expect(screen.getByText("r1c1")).toBeTruthy();
    expect(screen.getByText("r3c2")).toBeTruthy();
  });

  it("isRowSelected 传入时按行身份高亮，点击不挪高亮（回退模式点击才选中）", async () => {
    render(
      <Demo
        rows={rows([["name", "city"], ["Alice", "NYC"], ["Bob", "LA"]])}
        isRowSelected={(r) => r.name === "Bob"}
      />,
    );
    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    const rowOf = (text: string) =>
      screen.getByText(text).closest(".cursor-pointer") as HTMLElement;
    expect(rowOf("Bob").className).toContain("bg-primary/15");
    expect(rowOf("Alice").className).not.toContain("bg-primary/15");

    // 身份语义：点击别行不改变高亮归属（高亮由调用方数据驱动）
    fireEvent.click(screen.getByText("Alice"));
    expect(rowOf("Bob").className).toContain("bg-primary/15");
    expect(rowOf("Alice").className).not.toContain("bg-primary/15");
  });

  it("回退模式（未传 isRowSelected）：点击行获得选中高亮", async () => {
    render(<Demo rows={rows([["name"], ["Alice"], ["Bob"]])} />);
    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());

    const rowOf = (text: string) =>
      screen.getByText(text).closest(".cursor-pointer") as HTMLElement;
    expect(rowOf("Alice").className).not.toContain("bg-primary/15");

    fireEvent.click(screen.getByText("Bob"));
    expect(rowOf("Bob").className).toContain("bg-primary/15");
    expect(rowOf("Alice").className).not.toContain("bg-primary/15");
  });
});