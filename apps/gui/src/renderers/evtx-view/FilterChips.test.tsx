import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { FilterChips, buildFilterChips } from "./FilterChips";
import type { EventsFilters } from "~/pipelines/evtx-analysis";

describe("buildFilterChips", () => {
  it("returns empty for no filters", () => {
    expect(buildFilterChips({})).toEqual([]);
  });

  it("builds chips for all filter groups", () => {
    const chips = buildFilterChips({
      search_text: "4625",
      levels: [2, 3],
      time_start: "2026-01-01 00:00:00",
      time_end: "2026-01-02 00:00:00",
      event_ids: "1,3,5-99,-76",
      provider: "Kernel-Power",
      user_name: "SYSTEM",
    });
    const keys = chips.map((c) => c.key);
    expect(keys).toEqual([
      "search_text",
      "levels",
      "time",
      "event_ids",
      "provider",
      "user_name",
    ]);
    const levels = chips.find((c) => c.key === "levels");
    expect(levels?.label).toBe("级别: 错误+警告");
    const ids = chips.find((c) => c.key === "event_ids");
    expect(ids?.label).toBe("事件 ID: 1,3,5-99,-76");
  });

  it("long values are truncated in label but kept in title", () => {
    const long = "Microsoft-Windows-Very-Long-Provider-Name-For-Testing";
    const chips = buildFilterChips({ provider: long });
    expect(chips[0].label).toContain("…");
    expect(chips[0].title).toBe(long);
  });

  it("removal patch clears the right field", () => {
    const chips = buildFilterChips({ time_start: "a", time_end: "b", provider: "x" });
    const time = chips.find((c) => c.key === "time");
    expect(time?.patch).toEqual({ time_start: undefined, time_end: undefined });
  });
});

describe("FilterChips · event_data_fields", () => {
  it("EAV 字段筛选渲染 LogonType∈{...} chip，移除按字段剔除", () => {
    const onRemove = vi.fn();
    render(
      <FilterChips
        filters={{
          event_data_fields: [
            { field: "LogonType", values: ["2", "4", "10", "11", "12"] },
          ],
        }}
        onRemove={onRemove}
        onClearAll={vi.fn()}
      />,
    );
    expect(screen.getByText("LogonType∈{2,4,10,11,12}")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("移除筛选 edf-LogonType"));
    expect(onRemove).toHaveBeenCalledWith({ event_data_fields: [] });
  });
});

describe("FilterChips", () => {
  it("renders nothing without filters", () => {
    const { container } = render(
      <FilterChips filters={{}} onRemove={vi.fn()} onClearAll={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders chips with remove buttons and clear-all", () => {
    const onRemove = vi.fn();
    const onClearAll = vi.fn();
    const filters: EventsFilters = { levels: [2], provider: "SCM" };
    render(<FilterChips filters={filters} onRemove={onRemove} onClearAll={onClearAll} />);
    expect(screen.getByText("级别: 错误")).toBeTruthy();
    expect(screen.getByText("来源: SCM")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("移除筛选 provider"));
    expect(onRemove).toHaveBeenCalledWith({ provider: undefined });

    fireEvent.click(screen.getByText("清除全部"));
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });
});
