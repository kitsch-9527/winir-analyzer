import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ToolsIndex from "./index";
import { TOOL_DEFINITIONS } from "./tool-definitions";
import { KNOWN_RENDERERS, RENDERER_DEFS } from "~/renderers/index";

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe("工具区启动页", () => {
  it("渲染全部工具卡（渲染器派生卡 + 1 附卡）", () => {
    render(
      <MemoryRouter>
        <ToolsIndex />
      </MemoryRouter>,
    );
    // 数量派生自唯一事实源，别写死：渲染器卡 = RENDERER_DEFS.length，加 1 张组件直挂附卡（树）
    expect(TOOL_DEFINITIONS).toHaveLength(RENDERER_DEFS.length + 1);
    for (const def of TOOL_DEFINITIONS) {
      expect(screen.getByTestId(`tool-card-${def.id}`)).toBeTruthy();
    }
  });

  it("点卡导航到 /tools/:id", () => {
    render(
      <MemoryRouter>
        <ToolsIndex />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId("tool-card-csv"));
    expect(mockNavigate).toHaveBeenCalledWith("/tools/csv");
  });

  it("渲染器卡来自 KNOWN_RENDERERS（数量与注册表一致）", () => {
    render(
      <MemoryRouter>
        <ToolsIndex />
      </MemoryRouter>,
    );
    const rendererCards = TOOL_DEFINITIONS.filter((d) => d.render);
    expect(rendererCards).toHaveLength(KNOWN_RENDERERS.length);
    expect(rendererCards.map((d) => d.render)).toContain("sqlite-view");
    expect(rendererCards.map((d) => d.render)).toContain("file-tree-view");
  });
});