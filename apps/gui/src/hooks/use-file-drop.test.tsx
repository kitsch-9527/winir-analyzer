import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, act, waitFor } from "@testing-library/react";
import { useFileDrop } from "./use-file-drop";

// onDragDropEvent 返回的 unlisten 由测试手动 resolve：这样才能精确复现
// 「subscribe 的 promise 晚于卸载 resolve」这一竞态（StrictMode 双挂载时真实存在）。
const { mockIsTauri, handlers, resolvers, unlisten } = vi.hoisted(() => ({
  mockIsTauri: vi.fn(() => true),
  handlers: [] as Array<(event: unknown) => void>,
  resolvers: [] as Array<() => void>,
  unlisten: { count: 0 },
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: mockIsTauri }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: (handler: (event: unknown) => void) => {
      handlers.push(handler);
      return new Promise<() => void>((resolve) => {
        resolvers.push(() =>
          resolve(() => {
            unlisten.count += 1;
          }),
        );
      });
    },
  }),
}));

function Probe({ onDrop, renders }: { onDrop: (paths: string[]) => void; renders?: { count: number } }) {
  if (renders) renders.count += 1;
  const active = useFileDrop({ onDrop });
  return <div data-testid="active">{active ? "yes" : "no"}</div>;
}

/** 让 subscribeFileDrop 的 promise 全部落地（内含动态 import，需多个 tick）。 */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
  await waitFor(() => expect(handlers.length).toBeGreaterThan(0));
  await act(async () => {
    for (const resolve of resolvers.splice(0)) resolve();
  });
}

function emit(event: unknown) {
  act(() => {
    for (const h of handlers) h(event);
  });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockIsTauri.mockReturnValue(true);
  handlers.length = 0;
  resolvers.length = 0;
  unlisten.count = 0;
});

afterEach(() => {
  cleanup();
});

describe("useFileDrop", () => {
  it("enter/leave 驱动悬停态", async () => {
    const { getByTestId } = render(<Probe onDrop={() => {}} />);
    await flush();

    expect(getByTestId("active").textContent).toBe("no");
    emit({ payload: { type: "enter", paths: ["/a.zip"], position: { x: 0, y: 0 } } });
    expect(getByTestId("active").textContent).toBe("yes");
    emit({ payload: { type: "leave" } });
    expect(getByTestId("active").textContent).toBe("no");
  });

  it("over 是高频事件：连发 50 次不触发任何重渲染", async () => {
    const renders = { count: 0 };
    render(<Probe onDrop={() => {}} renders={renders} />);
    await flush();
    const before = renders.count;

    act(() => {
      for (let i = 0; i < 50; i++) {
        for (const h of handlers) h({ payload: { type: "over", position: { x: i, y: i } } });
      }
    });

    expect(renders.count).toBe(before);
  });

  it("drop 回调收到 paths 与坐标，并把悬停态复位", async () => {
    const onDrop = vi.fn();
    const { getByTestId } = render(<Probe onDrop={onDrop} />);
    await flush();

    emit({ payload: { type: "enter", paths: ["/a.log"], position: { x: 0, y: 0 } } });
    emit({ payload: { type: "drop", paths: ["/a.log"], position: { x: 7, y: 8 } } });

    expect(onDrop).toHaveBeenCalledWith(["/a.log"], { x: 7, y: 8 });
    expect(getByTestId("active").textContent).toBe("no");
  });

  it("空 paths 的 drop 不触发回调", async () => {
    const onDrop = vi.fn();
    render(<Probe onDrop={onDrop} />);
    await flush();

    emit({ payload: { type: "drop", paths: [], position: { x: 0, y: 0 } } });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("卸载即解绑", async () => {
    const { unmount } = render(<Probe onDrop={() => {}} />);
    await flush();
    expect(unlisten.count).toBe(0);

    unmount();
    expect(unlisten.count).toBe(1);
  });

  it("订阅 promise 晚于卸载 resolve 时就地自解绑（不漏 listener）", async () => {
    const { unmount } = render(<Probe onDrop={() => {}} />);
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(handlers.length).toBe(1));
    expect(resolvers.length).toBe(1);

    unmount();
    expect(unlisten.count).toBe(0); // 此时 promise 还没 resolve

    await act(async () => {
      for (const resolve of resolvers.splice(0)) resolve();
    });

    // disposed 标志生效：晚到的 unlisten 立刻被调用，不留悬挂监听
    expect(unlisten.count).toBe(1);
  });

  it("StrictMode 挂载后不遗留未解绑的 listener", async () => {
    const { unmount } = render(
      <StrictMode>
        <Probe onDrop={() => {}} />
      </StrictMode>,
    );
    await flush();

    unmount();
    await waitFor(() => expect(unlisten.count).toBe(handlers.length));
  });
});
