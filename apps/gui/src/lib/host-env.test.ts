import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockIsTauri, mockInvoke } = vi.hoisted(() => ({
  mockIsTauri: vi.fn(() => true),
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: mockIsTauri, invoke: mockInvoke }));

import { isElevated } from "./host-env";

beforeEach(() => {
  vi.clearAllMocks();
  mockIsTauri.mockReturnValue(true);
});

describe("isElevated", () => {
  it("命令返回 true → true", async () => {
    mockInvoke.mockResolvedValue(true);
    await expect(isElevated()).resolves.toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("is_elevated");
  });

  it("命令返回 false → false", async () => {
    mockInvoke.mockResolvedValue(false);
    await expect(isElevated()).resolves.toBe(false);
  });

  it("只认严格 true（后端返回意外值按未提升处理，不误报）", async () => {
    mockInvoke.mockResolvedValue("true");
    await expect(isElevated()).resolves.toBe(false);
  });

  it("非 Tauri 环境（浏览器 dev / vitest）不 invoke，直接 false", async () => {
    mockIsTauri.mockReturnValue(false);
    await expect(isElevated()).resolves.toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("命令失败 → false（提示不该让页面炸）", async () => {
    mockInvoke.mockRejectedValue(new Error("no such command"));
    await expect(isElevated()).resolves.toBe(false);
  });
});
