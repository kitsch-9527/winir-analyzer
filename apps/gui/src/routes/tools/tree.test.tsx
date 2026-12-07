// ── 工具区:树工具测试（由 verify-tree.test 移植）──

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { GitBranch } from "lucide-react";
import { TreeTool } from "./tree";
import type { ToolDef } from "./tool-definitions";

const def: ToolDef = { id: "tree", label: "树", description: "树形 JSON 查看", icon: GitBranch };

beforeEach(() => {
  cleanup();
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function selectJson(data: unknown, fileName = "custom.json") {
  const file = new File([JSON.stringify(data)], fileName, { type: "application/json" });
  fireEvent.change(screen.getByTestId("tree-file-input"), { target: { files: [file] } });
}

describe("工具区-树工具", () => {
  it("shows empty prompt when no file selected", () => {
    render(
      <MemoryRouter>
        <TreeTool def={def} />
      </MemoryRouter>,
    );
    expect(screen.getByText("请选择文件")).toBeTruthy();
  });

  it("renders file selection button with back link", () => {
    render(
      <MemoryRouter>
        <TreeTool def={def} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("tree-file-btn")).toBeTruthy();
    expect(screen.getByText("选择 JSON")).toBeTruthy();
    expect(screen.getByLabelText("返回工具区")).toBeTruthy();
  });

  it("loads custom JSON tree data after file selection", async () => {
    render(
      <MemoryRouter>
        <TreeTool def={def} />
      </MemoryRouter>,
    );

    expect(screen.getByText("请选择文件")).toBeTruthy();

    selectJson([
      { id: "n1", name: "Custom Root", children: [
        { id: "n2", name: "Child 1" },
      ]},
    ]);

    await waitFor(() => expect(screen.getByText("custom.json")).toBeTruthy());
    expect(screen.getByText(/2 节点/)).toBeTruthy();
  });
});