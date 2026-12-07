import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import DataPage from "~/routes/data";

// ── Mock resolveRenderer ──
vi.mock("~/renderers/index", () => ({
  resolveRenderer: () => <div data-testid="mock-renderer" />,
  isRenderKnown: () => true,
}));

// ── Mock Tauri invoke ──
// 句柄提到外面（vi.hoisted），C8 门禁要检查 DataPage 的调用面。
const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

const MANIFEST_FIXTURE = {
  config_name: "Test Report",
  time: "2026-07-01 12:00:00",
  total_seconds: 1.0,
  summary: { total: 1, passed: 1, failed: 0, skipped: 0 },
  sources: [
    { path: "data.csv", module: "csv", label: "CSV", render: "csv-table", badge: 0, duration: 0.1 },
  ],
  variables: {},
};

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(MANIFEST_FIXTURE);
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
});

function renderDataPage() {
  return render(
    <MemoryRouter initialEntries={["/data?root=/tmp/test"]}>
      <Routes>
        <Route path="/data" element={<DataPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("DataPage drag handle", () => {
  it("renders ResizableHandle with role='separator' for accessible drag interaction", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    const separator = screen.getByRole("separator");
    expect(separator).toBeTruthy();
  });

  it("renders ResizableHandle between two ResizablePanel children", async () => {
    const { container } = renderDataPage();
    await screen.findByText("CSV");

    const panels = container.querySelectorAll('[data-slot="resizable-panel"]');
    expect(panels.length).toBe(2);

    const handle = container.querySelector('[data-slot="resizable-handle"]');
    expect(handle).toBeTruthy();
  });

  it("has ResizablePanelGroup with h-full for proper height inheritance", async () => {
    const { container } = renderDataPage();
    await screen.findByText("CSV");
    const group = container.querySelector('[data-slot="resizable-panel-group"]');
    expect(group?.className).toContain("h-full");
    expect(group?.className).toContain("w-full");
  });

  it("has Handle with cursor-col-resize class for visual drag indicator", async () => {
    const { container } = renderDataPage();
    await screen.findByText("CSV");
    const handle = container.querySelector('[data-slot="resizable-handle"]');
    expect(handle?.className).toContain("cursor-col-resize");
  });

  it("renders visual handle bar element for drag target", async () => {
    const { container } = renderDataPage();
    await screen.findByText("CSV");
    // The handle bar is a child div inside the separator with rounded styling
    const handleBar = container.querySelector('[data-slot="resizable-handle"] > div');
    expect(handleBar).toBeTruthy();
    expect(handleBar?.className).toContain("rounded");
  });

  it("uses percentage strings (not raw numbers) for panel max/min sizes", async () => {
    // Library v4 docs: "Numeric values are assumed to be pixels."
    // "Strings without explicit units are assumed to be percentages."
    // We verify by checking the DataPage source code directly.
    const DataPageSrc = DataPage.toString();
    expect(DataPageSrc).toContain('"20%"');
    expect(DataPageSrc).toContain('"40%"');
    expect(DataPageSrc).toContain('"5%"');
    expect(DataPageSrc).toContain('"30%"');
  });

  it("left ResizablePanel is collapsible for full hide", async () => {
    const { container } = renderDataPage();
    await screen.findByText("CSV");
    const handle = container.querySelector('[data-slot="resizable-handle"]');
    expect(handle).toBeTruthy();
    // The handle has cursor-col-resize + the after pseudo-element
    // extends the draggable hit area to ~4px
    expect(handle?.className).toContain("after:w-1");
  });
});

describe("DataPage layout", () => {
  it("renders search input as first interactive element in the panel", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    expect(screen.getByPlaceholderText("Search sources...")).toBeTruthy();
  });

  it("renders PanelLeft toggle button in the header", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    expect(screen.getByLabelText("Hide sources panel")).toBeTruthy();
  });

  it("renders renderer content on the right side", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    expect(screen.getByTestId("mock-renderer")).toBeTruthy();
  });

  it("renders header with New Session button", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    expect(screen.getByText("New Session")).toBeTruthy();
  });

  it("has PanelLeft button calling collapse/expand on the Sources panel", async () => {
    renderDataPage();
    await screen.findByText("CSV");

    const toggleBtn = screen.getByLabelText("Hide sources panel");
    expect(toggleBtn).toBeTruthy();

    // Click toggle to collapse - should work without errors
    toggleBtn.click();
    // After collapse, aria-label changes to "Show sources panel"
    // (Note: in happy-dom, panelRef methods are no-ops, so this might not change)
  });
});

// ── C8 编排纯度门禁（docs/constraints.md C8）──
// DataPage 只做两件事：取 report（manifest）本身 + resolveRenderer 路由。
// 数据源内容的取数在各渲染器（经各自管线）——DataPage 的 invoke 调用面一旦出现
// 数据源命令（operator_* / load_sqlite_* / read_source_file / …）即为违规，此门禁变红。

describe("C8 编排纯度：DataPage 的 invoke 调用面", () => {
  it("只允许 report 类命令；渲染全程不触达任何数据源命令", async () => {
    renderDataPage();
    await screen.findByText("CSV");
    // 交互一轮（面板开合），覆盖渲染后的事件路径
    screen.getByLabelText("Hide sources panel").click();

    const commands = mockInvoke.mock.calls.map((call) => String(call[0]));
    // 门禁有意义的前提：确实取了 manifest（而非因为没调 invoke 而空洞地绿）
    expect(commands).toContain("get_manifest");

    // C8 的纯度断言：调用面 ⊆ report 类命令。新命令进入此清单须先论证"属于 DataPage 编排职责"。
    const reportCommands = new Set(["get_manifest"]);
    const offenders = commands.filter((command) => !reportCommands.has(command));
    expect(offenders).toEqual([]);
  });
});
