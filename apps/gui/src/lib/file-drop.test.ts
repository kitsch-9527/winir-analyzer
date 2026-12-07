import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockIsTauri, mockOnDragDropEvent, mockUnlisten } = vi.hoisted(() => ({
  mockIsTauri: vi.fn(() => true),
  mockOnDragDropEvent: vi.fn(),
  mockUnlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: mockIsTauri }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: mockOnDragDropEvent }),
}));

import { subscribeFileDrop, type FileDropEvent } from "./file-drop";

let emit: ((event: unknown) => void) | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  emit = undefined;
  mockIsTauri.mockReturnValue(true);
  mockOnDragDropEvent.mockImplementation(async (handler: (event: unknown) => void) => {
    emit = handler;
    return mockUnlisten;
  });
});

describe("subscribeFileDrop", () => {
  it("把四种原生事件归一化后交给回调，并原样返回 unlisten", async () => {
    const events: FileDropEvent[] = [];
    const unlisten = await subscribeFileDrop((e) => events.push(e));
    expect(unlisten).toBe(mockUnlisten);

    emit!({ payload: { type: "enter", paths: ["C:\\a.zip"], position: { x: 1, y: 2 } } });
    emit!({ payload: { type: "over", position: { x: 3, y: 4 } } });
    emit!({ payload: { type: "drop", paths: ["C:\\a.zip"], position: { x: 5, y: 6 } } });
    emit!({ payload: { type: "leave" } });

    expect(events).toEqual([
      { kind: "enter", paths: ["C:\\a.zip"], position: { x: 1, y: 2 } },
      // over/leave 不带 paths：归一化为空数组，消费方不必再判 undefined
      { kind: "over", paths: [], position: { x: 3, y: 4 } },
      { kind: "drop", paths: ["C:\\a.zip"], position: { x: 5, y: 6 } },
      { kind: "leave", paths: [] },
    ]);
  });

  it("只订阅一次（一次解绑覆盖四个事件）", async () => {
    await subscribeFileDrop(() => {});
    expect(mockOnDragDropEvent).toHaveBeenCalledTimes(1);
  });

  it("非 Tauri 环境（浏览器 dev / vitest）不订阅、不抛错", async () => {
    mockIsTauri.mockReturnValue(false);
    const handler = vi.fn();

    const unlisten = await subscribeFileDrop(handler);

    expect(mockOnDragDropEvent).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(() => unlisten()).not.toThrow();
  });
});
