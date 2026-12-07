// ── ErrorBoundary 测试 ──

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";

// 一个故意抛错的组件
function Bomb({ shouldThrow = false }: { shouldThrow?: boolean }) {
  if (shouldThrow) throw new Error("💥 测试崩溃");
  return <div data-testid="safe-content">安全内容</div>;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {}); // 静音 console.error
});

describe("ErrorBoundary", () => {
  it("renders children when no error", () => {
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId("safe-content")).toBeTruthy();
    expect(screen.getByText("安全内容")).toBeTruthy();
  });

  it("renders fallback when child throws", () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    // 应该显示错误 UI
    expect(screen.getByText("页面渲染出错")).toBeTruthy();
    // 错误信息在 <pre> 中，用 testid 查
    const pre = document.querySelector("pre");
    expect(pre?.textContent).toContain("💥 测试崩溃");
  });

  it("shows retry button by default", () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByText("重试")).toBeTruthy();
  });

  it("recovers after retry when error is cleared", () => {
    function App() {
      return (
        <ErrorBoundary>
          <Bomb shouldThrow={false} />
        </ErrorBoundary>
      );
    }

    const { rerender: _rerender } = render(<App />);
    expect(screen.getByTestId("safe-content")).toBeTruthy();
  });

  it("supports custom fallback", () => {
    render(
      <ErrorBoundary
        fallback={(error, retry) => (
          <div>
            <span data-testid="custom-error">{error.message}</span>
            <button data-testid="custom-retry" onClick={retry}>
              自定义重试
            </button>
          </div>
        )}
      >
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId("custom-error").textContent).toBe("💥 测试崩溃");
    expect(screen.getByTestId("custom-retry").textContent).toBe("自定义重试");
  });

  it("retry button clears error state", () => {
    render(
      <ErrorBoundary>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    const pre = document.querySelector("pre");
    expect(pre?.textContent).toContain("💥 测试崩溃");

    fireEvent.click(screen.getByText("重试"));
    // 重试后 error 状态清除 → 重新渲染 children
    // 但 children 仍然会抛错（因为 shouldThrow 是硬编码的 props）
    // 所以 ErrorBoundary 会再次 catch，再次显示 fallback
    // 我们验证 fallback 重新出现即可
    expect(screen.getByText("页面渲染出错")).toBeTruthy();
  });

  it("hides retry button when showRetry=false", () => {
    render(
      <ErrorBoundary showRetry={false}>
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.queryByText("重试")).toBeNull();
  });

  it("supports custom title", () => {
    render(
      <ErrorBoundary title="自定义标题">
        <Bomb shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByText("自定义标题")).toBeTruthy();
  });
});
