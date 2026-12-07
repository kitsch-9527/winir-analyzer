import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { mockIsElevated } = vi.hoisted(() => ({ mockIsElevated: vi.fn() }));
vi.mock("~/lib/host-env", () => ({ isElevated: mockIsElevated }));

import { ElevationNotice } from "./elevation-notice";

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("ElevationNotice", () => {
  it("非提升时什么都不渲染（不能给 99% 的用户添噪声）", async () => {
    mockIsElevated.mockResolvedValue(false);
    const { container } = render(<ElevationNotice />);

    await waitFor(() => expect(mockIsElevated).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("提升时给出可执行提示：说明原因（UIPI）与出路（改选文件 / 普通权限重启）", async () => {
    mockIsElevated.mockResolvedValue(true);
    render(<ElevationNotice />);

    const el = await screen.findByTestId("elevation-notice");
    expect(el.textContent).toContain("管理员");
    expect(el.textContent).toContain("UIPI");
    expect(el.textContent).toContain("拖拽不会有任何反应");
    expect(el.textContent).toContain("以普通权限重启");
  });
});
