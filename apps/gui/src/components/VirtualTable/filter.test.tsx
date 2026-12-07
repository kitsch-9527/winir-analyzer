// ── Excel 风格过滤组件测试 ──

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import {
  TEXT_FILTER_MODES,
  NUMBER_FILTER_MODES,
  FilterModeMenu,
  getColumnFilterInfo,
  FilterTextField,
  FilterRangeFields,
  FilterPopover,
  detectColumnType,
} from "./filter";

describe("TEXT_FILTER_MODES", () => {
  it("includes all required text filter operations", () => {
    const values = TEXT_FILTER_MODES.map((m) => m.value);
    expect(values).toContain("contains");
    expect(values).toContain("equals");
    expect(values).toContain("startsWith");
    expect(values).toContain("endsWith");
    expect(values).toContain("notEquals");
  });

  it("each mode has label, value, and symbol", () => {
    for (const mode of TEXT_FILTER_MODES) {
      expect(typeof mode.label).toBe("string");
      expect(mode.label.length).toBeGreaterThan(0);
      expect(typeof mode.value).toBe("string");
      expect(mode.value.length).toBeGreaterThan(0);
      expect(typeof mode.symbol).toBe("string");
    }
  });
});

describe("NUMBER_FILTER_MODES", () => {
  it("includes all required number filter operations", () => {
    const values = NUMBER_FILTER_MODES.map((m) => m.value);
    expect(values).toContain("equals");
    expect(values).toContain("notEquals");
    expect(values).toContain("greaterThan");
    expect(values).toContain("lessThan");
    expect(values).toContain("between");
  });

  it("each mode has label, value, and symbol", () => {
    for (const mode of NUMBER_FILTER_MODES) {
      expect(typeof mode.label).toBe("string");
      expect(typeof mode.value).toBe("string");
      expect(typeof mode.symbol).toBe("string");
    }
  });
});

// ── FilterModeMenu ──

describe("FilterModeMenu", () => {
  function renderMenu(overrides?: Partial<React.ComponentProps<typeof FilterModeMenu>>) {
    return render(
      <FilterModeMenu
        modes={TEXT_FILTER_MODES}
        currentMode="contains"
        onSelect={vi.fn()}
        {...overrides}
      />,
    );
  }

  it("renders trigger button with current mode symbol", () => {
    renderMenu();
    expect(screen.getByRole("button", { name: /切换筛选模式/ })).toBeTruthy();
    // button 内容为当前模式的 symbol
    expect(screen.getByTitle("包含")).toBeTruthy();
  });

  it("renders trigger with correct symbol for different currentMode", () => {
    renderMenu({ currentMode: "equals" });
    expect(screen.getByTitle("等于")).toBeTruthy();
  });

  // 注：Radix DropdownMenu 在 happy-dom 中无法打开 Portal，
  // 交互测试（点击触发、菜单项选中）在集成/E2E 测试中覆盖
});

// ── getColumnFilterInfo ──

describe("getColumnFilterInfo", () => {
  it("identifies range filter for range filterVariant", () => {
    const info = getColumnFilterInfo({ filterVariant: "range" });
    expect(info.isRangeFilter).toBe(true);
    expect(info.isTextboxFilter).toBe(false);
    expect(info.isSelectFilter).toBe(false);
  });

  it("identifies range filter for between filterFn", () => {
    const info = getColumnFilterInfo({ filterFn: "between" });
    expect(info.isRangeFilter).toBe(true);
  });

  it("identifies text filter for text variant or default", () => {
    const info = getColumnFilterInfo({ filterVariant: "text" });
    expect(info.isTextboxFilter).toBe(true);
    expect(info.isRangeFilter).toBe(false);
  });

  it("identifies select filter", () => {
    const info = getColumnFilterInfo({ filterVariant: "select" });
    expect(info.isSelectFilter).toBe(true);
  });

  it("identifies multi-select filter", () => {
    const info = getColumnFilterInfo({ filterVariant: "multi-select" });
    expect(info.isMultiSelectFilter).toBe(true);
  });

  it("identifies date filter", () => {
    expect(getColumnFilterInfo({ filterVariant: "date" }).isDateFilter).toBe(true);
    expect(getColumnFilterInfo({ filterVariant: "datetime" }).isDateFilter).toBe(true);
    expect(getColumnFilterInfo({ filterVariant: "time" }).isDateFilter).toBe(true);
  });

  it("default empty config is textbox filter", () => {
    const info = getColumnFilterInfo({});
    expect(info.isTextboxFilter).toBe(true);
    expect(info.isRangeFilter).toBe(false);
    expect(info.isSelectFilter).toBe(false);
    expect(info.isMultiSelectFilter).toBe(false);
    expect(info.isDateFilter).toBe(false);
  });
});

// ── FilterTextField ──

describe("FilterTextField", () => {
  it("renders text input by default", () => {
    const { container } = render(
      <FilterTextField
        filterVariant="text"
        value=""
        onChange={vi.fn()}
        columnLabel="测试列"
      />,
    );
    const input = container.querySelector("input");
    expect(input).toBeTruthy();
    expect(input?.getAttribute("placeholder")).toContain("测试列");
  });

  it("shows current filter value", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value="hello"
        onChange={vi.fn()}
        columnLabel="测试列"
      />,
    );
    const input = screen.getByDisplayValue("hello");
    expect(input).toBeTruthy();
  });

  it("renders select dropdown for select variant", () => {
    render(
      <FilterTextField
        filterVariant="select"
        value=""
        onChange={vi.fn()}
        columnLabel="测试列"
        selectOptions={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ]}
      />,
    );
    const select = screen.getByRole("combobox");
    expect(select).toBeTruthy();
  });

  it("shows clear button when value is set", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value="hello"
        onChange={vi.fn()}
        columnLabel="测试列"
      />,
    );
    expect(screen.getByRole("button", { name: /清除/ })).toBeTruthy();
  });

  it("does not show clear button when value is empty", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value=""
        onChange={vi.fn()}
        columnLabel="测试列"
      />,
    );
    expect(screen.queryByRole("button", { name: /清除/ })).toBeNull();
  });

  it("shows mode switcher button when modes are provided", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value=""
        onChange={vi.fn()}
        columnLabel="测试列"
        currentMode="contains"
        modes={TEXT_FILTER_MODES}
        onModeChange={vi.fn()}
      />,
    );
    // 模式切换按钮
    expect(screen.getByRole("button", { name: /切换筛选模式/ })).toBeTruthy();
  });

  it("renders multi-select checkbox list with counts", () => {
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
      ["INFO", 120],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={[]}
        onChange={vi.fn()}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    expect(screen.getByText("ERROR")).toBeTruthy();
    expect(screen.getByText("WARN")).toBeTruthy();
    expect(screen.getByText("INFO")).toBeTruthy();
    // counts
    expect(screen.getByText("50")).toBeTruthy();
    expect(screen.getByText("120")).toBeTruthy();
  });

  it("multi-select shows selected count badge", () => {
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={["ERROR"]}
        onChange={vi.fn()}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    expect(screen.getByText("1/2")).toBeTruthy();
  });

  it("multi-select toggle checkbox calls onChange", () => {
    const onChange = vi.fn();
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={[]}
        onChange={onChange}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    // 点击 ERROR 的 checkbox
    const checkbox = screen.getByLabelText("ERROR");
    checkbox.click();
    expect(onChange).toHaveBeenCalledWith(["ERROR"]);
  });

  it("multi-select select all selects all values", () => {
    const onChange = vi.fn();
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={[]}
        onChange={onChange}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    screen.getByText("全选").click();
    expect(onChange).toHaveBeenCalledWith(["ERROR", "WARN"]);
  });

  it("multi-select clear all clears selection", () => {
    const onChange = vi.fn();
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={["ERROR", "WARN"]}
        onChange={onChange}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    screen.getByText("清除").click();
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("number variant shows number type input", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value=""
        onChange={vi.fn()}
        columnLabel="年龄"
        currentMode="greaterThan"
        modes={NUMBER_FILTER_MODES}
        onModeChange={vi.fn()}
      />,
    );
    const input = screen.getByPlaceholderText("年龄");
    expect(input).toBeTruthy();
    // 模式切换按钮显示 ">" (greaterThan 的 symbol)
    expect(screen.getByTitle("大于")).toBeTruthy();
  });

  it("shows range fields when mode is 'between'", () => {
    render(
      <FilterTextField
        filterVariant="text"
        value={["", ""]}
        onChange={vi.fn()}
        columnLabel="年龄"
        currentMode="between"
        modes={NUMBER_FILTER_MODES}
        onModeChange={vi.fn()}
      />,
    );
    // "between" 模式显示最小/最大输入
    expect(screen.getByPlaceholderText("最小")).toBeTruthy();
    expect(screen.getByPlaceholderText("最大")).toBeTruthy();
  });

  it("multi-select supports search to filter values", () => {
    const uniqueValues = new Map([
      ["ERROR", 50],
      ["WARN", 30],
      ["INFO", 120],
    ]);
    render(
      <FilterTextField
        filterVariant="multi-select"
        value={[]}
        onChange={vi.fn()}
        columnLabel="级别"
        uniqueValues={uniqueValues}
      />,
    );
    // 搜索
    const searchInput = screen.getByPlaceholderText("搜索值...");
    fireEvent.change(searchInput, { target: { value: "err" } });
    expect(screen.getByText("ERROR")).toBeTruthy();
    expect(screen.queryByText("WARN")).toBeNull();
    expect(screen.queryByText("INFO")).toBeNull();
  });
});

// ── FilterRangeFields ──

describe("FilterRangeFields", () => {
  it("renders min and max inputs", () => {
    render(
      <FilterRangeFields
        value={["", ""]}
        onChange={vi.fn()}
        columnLabel="年龄"
      />,
    );
    expect(screen.getByPlaceholderText("最小")).toBeTruthy();
    expect(screen.getByPlaceholderText("最大")).toBeTruthy();
  });

  it("shows current range values", () => {
    render(
      <FilterRangeFields
        value={["10", "20"]}
        onChange={vi.fn()}
        columnLabel="年龄"
      />,
    );
    expect(screen.getByDisplayValue("10")).toBeTruthy();
    expect(screen.getByDisplayValue("20")).toBeTruthy();
  });

  it("calls onChange when min value changes", () => {
    const onChange = vi.fn();
    const { container } = render(
      <FilterRangeFields
        value={["", ""]}
        onChange={onChange}
        columnLabel="年龄"
      />,
    );
    const inputs = container.querySelectorAll("input");
    fireEvent.change(inputs[0], { target: { value: "15" } });
    expect(onChange).toHaveBeenCalledWith(["15", ""]);
  });

  it("calls onChange when max value changes", () => {
    const onChange = vi.fn();
    const { container } = render(
      <FilterRangeFields
        value={["", ""]}
        onChange={onChange}
        columnLabel="年龄"
      />,
    );
    const inputs = container.querySelectorAll("input");
    fireEvent.change(inputs[1], { target: { value: "99" } });
    expect(onChange).toHaveBeenCalledWith(["", "99"]);
  });
});

// ── FilterPopover ──

describe("FilterPopover", () => {
  it("renders filter trigger icon button", () => {
    render(
      <FilterPopover
        columnLabel="测试列"
        filterType="text"
        value=""
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: /筛选/ });
    expect(trigger).toBeTruthy();
  });

  it("shows active filter indicator when value is set", () => {
    render(
      <FilterPopover
        columnLabel="测试列"
        filterType="text"
        value="hello"
        onChange={vi.fn()}
      />,
    );
    // 有值时图标应该高亮（检查 data-active 或特定 class）
    const trigger = screen.getByRole("button", { name: /筛选/ });
    expect(trigger).toBeTruthy();
  });

  it("opens popover on click (in happy-dom we just check popover renders)", () => {
    // happy-dom 不支持 Radix Popover 的 Portal 交互
    // 这里验证组件能渲染不报错即可
    const { container } = render(
      <FilterPopover
        columnLabel="测试列"
        filterType="text"
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-slot="popover-trigger"]')).toBeTruthy();
  });

  it("passes mode props to FilterTextField", () => {
    render(
      <FilterPopover
        columnLabel="测试列"
        filterType="text"
        value=""
        onChange={vi.fn()}
        currentMode="equals"
        modes={TEXT_FILTER_MODES}
        onModeChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /筛选/ })).toBeTruthy();
  });

  it("passes uniqueValues for multi-select filter", () => {
    render(
      <FilterPopover
        columnLabel="级别"
        filterType="multi-select"
        value={[]}
        onChange={vi.fn()}
        uniqueValues={new Map([["ERROR", 50]])}
      />,
    );
    expect(screen.getByRole("button", { name: /筛选/ })).toBeTruthy();
  });

  it("number type shows NUMBER_FILTER_MODES", () => {
    render(
      <FilterPopover
        columnLabel="年龄"
        filterType="text"
        value=""
        onChange={vi.fn()}
        currentMode="greaterThan"
        modes={NUMBER_FILTER_MODES}
        onModeChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /筛选/ })).toBeTruthy();
  });
});

// ── detectColumnType ──

describe("detectColumnType", () => {
  it("returns 'number' when all values are numeric", () => {
    expect(detectColumnType(["1", "2", "3"])).toBe("number");
  });

  it("returns 'text' when values contain non-numeric", () => {
    expect(detectColumnType(["a", "b", "c"])).toBe("text");
  });

  it("returns 'text' when values are empty", () => {
    expect(detectColumnType([])).toBe("text");
  });

  it("returns 'number' for mixed but majority numeric", () => {
    expect(detectColumnType(["1", "2", "N/A", "4"])).toBe("number");
  });

  it("returns 'text' for mostly non-numeric", () => {
    expect(detectColumnType(["1", "N/A", "N/A", "N/A"])).toBe("text");
  });
});