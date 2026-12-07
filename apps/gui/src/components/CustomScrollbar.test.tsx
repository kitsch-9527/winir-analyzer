// ── CustomScrollbar hook 稳定性测试 ──
// 验证 totalHeight 从 0→正数 时不会触发 React "Rendered more hooks" 错误

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { CustomScrollbar } from "./CustomScrollbar";

describe("CustomScrollbar hook count stability", () => {
  it("survives totalHeight transition from 0 to positive (no 'more hooks' crash)", () => {
    // 第一次渲染：无数据 → totalHeight=0 → early return path
    const { rerender } = render(
      <CustomScrollbar
        totalHeight={0}
        viewportHeight={600}
        scrollTop={0}
        onScroll={() => {}}
      />,
    );

    // 第二次渲染：数据加载 → totalHeight=2800000 → full render path
    // 如果 early return 在 hook 之前，这里会 "Rendered more hooks"
    expect(() =>
      rerender(
        <CustomScrollbar
          totalHeight={2800000}
          viewportHeight={600}
          scrollTop={0}
          onScroll={() => {}}
        />,
      ),
    ).not.toThrow();
  });

  it("survives viewportHeight transition from 0 to positive", () => {
    const { rerender } = render(
      <CustomScrollbar
        totalHeight={2800000}
        viewportHeight={0}
        scrollTop={0}
        onScroll={() => {}}
      />,
    );

    expect(() =>
      rerender(
        <CustomScrollbar
          totalHeight={2800000}
          viewportHeight={600}
          scrollTop={0}
          onScroll={() => {}}
        />,
      ),
    ).not.toThrow();
  });

  it("renders placeholder div when no scroll needed", () => {
    const { container } = render(
      <CustomScrollbar
        totalHeight={0}
        viewportHeight={600}
        scrollTop={0}
        onScroll={() => {}}
      />,
    );
    // 应该返回一个 14px 宽的空 div（不返回 null）
    const div = container.firstChild as HTMLElement;
    expect(div).toBeTruthy();
    expect(div.style.width).toBe("14px");
  });

  it("renders full scrollbar when scroll needed", () => {
    const { container } = render(
      <CustomScrollbar
        totalHeight={2800000}
        viewportHeight={600}
        scrollTop={0}
        onScroll={() => {}}
      />,
    );
    const div = container.firstChild as HTMLElement;
    expect(div).toBeTruthy();
    // 完整 scrollbar 有 cursor-pointer class
    expect(div.className).toContain("cursor-pointer");
  });
});
