import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

// ── 回归背景：React Portal 的事件沿【组件树】冒泡（非 DOM 树）。
// 虚拟表格的 onWheel 是悬浮框（Portal 内容）在组件树上的祖先——
// 悬浮框里的滚轮曾触发表格 handleWheel：preventDefault 杀掉悬浮框
// 原生滚动并同步滚动列表。HoverCardContent 现以 stopPropagation 隔离。──

describe("HoverCardContent 滚轮隔离", () => {
  it("悬浮框内的 wheel 不冒泡到 React 祖先（修列表同步滚动）", () => {
    const parentWheel = vi.fn();
    render(
      <div onWheel={parentWheel}>
        <HoverCard open>
          <HoverCardTrigger>trigger</HoverCardTrigger>
          <HoverCardContent data-testid="hc-content">
            <p>出错应用程序名称: mysqld.exe（超长文本…）</p>
          </HoverCardContent>
        </HoverCard>
      </div>,
    );

    const content = screen.getByTestId("hc-content");
    fireEvent.wheel(content, { deltaY: 120, bubbles: true, cancelable: true });

    expect(parentWheel).not.toHaveBeenCalled();
  });

  it("悬浮框外的 wheel 正常冒泡（列表自身滚动不受影响）", () => {
    const parentWheel = vi.fn();
    render(
      <div onWheel={parentWheel}>
        <div data-testid="outside">row</div>
      </div>,
    );

    fireEvent.wheel(screen.getByTestId("outside"), {
      deltaY: 120,
      bubbles: true,
      cancelable: true,
    });

    expect(parentWheel).toHaveBeenCalledTimes(1);
  });
});
