import { render, screen, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RegValuePanel } from "./reg-value-panel";
import type { RegNode } from "~/lib/generated/RegNode";

const baseNode: RegNode = {
  name: "TestKey",
  full_path: "HKEY_CURRENT_USER\\Software\\TestKey",
  has_children: false,
  children: [],
  values: [],
};

beforeEach(() => {
  cleanup();
  // happy-dom 无 ResizeObserver：VirtualTable 挂载要测量视口
  vi.stubGlobal("ResizeObserver", vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RegValuePanel", () => {
  it("shows no-values message when values array is empty", () => {
    render(<RegValuePanel node={baseNode} />);
    expect(screen.getByText("No values for this key")).toBeTruthy();
  });

  it("renders value rows when values are present", async () => {
    const nodeWithValues: RegNode = {
      ...baseNode,
      values: [
        { name: "@", value_type: "Sz", display: "(default)" },
        { name: "Version", value_type: "Sz", display: "1.0.0" },
        { name: "Count", value_type: "Dword", display: "42 (0x0000002a)" },
      ],
    };
    render(<RegValuePanel node={nodeWithValues} />);

    expect(await screen.findByText("(default)")).toBeTruthy();
    expect(screen.getByText("1.0.0")).toBeTruthy();
    expect(screen.getByText("42 (0x0000002a)")).toBeTruthy();
    // 列头
    expect(screen.getByText("Name")).toBeTruthy();
    expect(screen.getByText("Type")).toBeTruthy();
    expect(screen.getByText("Value")).toBeTruthy();
  });

  it("renders type labels correctly for each value type", async () => {
    const nodeWithTypes: RegNode = {
      ...baseNode,
      values: [
        { name: "s", value_type: "Sz", display: "str" },
        { name: "e", value_type: "ExpandSz", display: "%PATH%" },
        { name: "m", value_type: "MultiSz", display: "a\nb\nc" },
        { name: "d", value_type: "Dword", display: "42" },
        { name: "q", value_type: "Qword", display: "99" },
        { name: "b", value_type: "Binary", display: "00 01 ff" },
        { name: "h", value_type: "Hex", display: "ab cd" },
      ],
    };
    render(<RegValuePanel node={nodeWithTypes} />);

    expect(await screen.findByText("REG_SZ")).toBeTruthy();
    expect(screen.getByText("REG_EXPAND_SZ")).toBeTruthy();
    expect(screen.getByText("REG_MULTI_SZ")).toBeTruthy();
    expect(screen.getByText("REG_DWORD")).toBeTruthy();
    expect(screen.getByText("REG_QWORD")).toBeTruthy();
    expect(screen.getByText("REG_BINARY")).toBeTruthy();
    expect(screen.getByText("REG_NONE")).toBeTruthy();
  });

  it("uses shadcn primary color for Dword/Qword values", async () => {
    const node: RegNode = {
      ...baseNode,
      values: [
        { name: "Count", value_type: "Dword", display: "42 (0x0000002a)" },
        { name: "Size", value_type: "Qword", display: "99 (0x63)" },
      ],
    };
    const { container } = render(<RegValuePanel node={node} />);

    const cells = await (async () => { await screen.findByText("42 (0x0000002a)"); return container.querySelectorAll(".text-primary"); })();
    expect(cells.length).toBeGreaterThanOrEqual(2);
    expect(Array.from(cells).some((c) => c.textContent?.includes("0x0000002a"))).toBeTruthy();
  });

  it("shows (Default) label for @ name", async () => {
    const node: RegNode = {
      ...baseNode,
      values: [{ name: "@", value_type: "Sz", display: "default value" }],
    };
    render(<RegValuePanel node={node} />);
    expect(await screen.findByText("(Default)")).toBeTruthy();
  });

  it("highlights matching text in Name column when searchHighlight is set", async () => {
    const node: RegNode = {
      ...baseNode,
      values: [
        { name: "Version", value_type: "Sz", display: "1.0.0" },
        { name: "BuildNumber", value_type: "Sz", display: "12345" },
      ],
    };
    const { container } = render(<RegValuePanel node={node} searchHighlight="Version" />);

    await screen.findByText("Version");
    const marks = container.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks[0].textContent).toBe("Version");
  });

  it("highlights matching text in Value column when searchHighlight is set", async () => {
    const node: RegNode = {
      ...baseNode,
      values: [
        { name: "Ver", value_type: "Sz", display: "1.0.0-beta" },
        { name: "Desc", value_type: "Sz", display: "beta release" },
      ],
    };
    const { container } = render(<RegValuePanel node={node} searchHighlight="beta" />);

    // 等待数据渲染后查 mark（"beta" 直接文本出现在多个 <mark> 内）
    await screen.findAllByText("beta");
    const marks = container.querySelectorAll("mark");
    // "beta" 出现在两行的值里
    expect(marks.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps full long value text in DOM (title 悬停可读)", async () => {
    const longString = "A".repeat(500);
    const node: RegNode = {
      ...baseNode,
      values: [{ name: "LongPath", value_type: "Sz", display: longString }],
    };
    render(<RegValuePanel node={node} />);

    expect(await screen.findByText(longString)).toBeTruthy();
  });
});