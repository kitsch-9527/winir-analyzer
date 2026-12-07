import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { FileTree } from "~/components/sidebar/file-tree";
import type { TreeNode } from "~/lib/tree-items";

// ── Mock useTreeDimensions ──

const mockObserve = vi.fn();
const mockDisconnect = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    vi.fn(() => ({
      observe: mockObserve,
      unobserve: vi.fn(),
      disconnect: mockDisconnect,
    })),
  );
});

// ── Sample data ──

const leaf: TreeNode = {
  module: "csv",
  label: "CSV",
  type: "leaf",
  path: "data.csv",
  badge: 3,
};

const branch: TreeNode = {
  module: "evtx",
  label: "Event Logs",
  type: "branch",
  badge: 7,
  children: [
    { module: "evtx", label: "Event Logs", type: "leaf", path: "a.evtx", badge: 2 },
    { module: "evtx", label: "Event Logs", type: "leaf", path: "b.evtx", badge: 5 },
  ],
};

// ── Helper ──

function clickTreeItem(name: string) {
  const el = screen.getByText(name).closest('[role="treeitem"]');
  if (!el) throw new Error(`Could not find treeitem containing "${name}"`);
  fireEvent.click(el);
}

// ── Tests ──

describe("FileTree", () => {
  it("renders copy-folder list entry（folderEntry) by its label, not the folder basename", () => {
    const entry: TreeNode = {
      module: "copy",
      label: "全部文件 (36)",
      type: "leaf",
      path: "Sysdiag/db",
      badge: 0,
      folderEntry: true,
    };
    const onSelect = vi.fn();
    render(<FileTree items={[entry]} onSelect={onSelect} />);

    // 显示 label（全部文件 (N)），而不是路径 basename（db）——修复假“db”撞名
    expect(screen.getByText("全部文件 (36)")).toBeTruthy();
    expect(screen.queryByText("db")).toBeNull();

    clickTreeItem("全部文件 (36)");
    expect(onSelect).toHaveBeenCalledWith(entry);
  });

  it("renders a leaf item as a clickable element showing the file name", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[leaf]} onSelect={onSelect} />);

    expect(screen.getByText("data.csv")).toBeTruthy();

    clickTreeItem("data.csv");
    expect(onSelect).toHaveBeenCalledWith(leaf);
  });

  it("expands and collapses a branch on click", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[branch]} onSelect={onSelect} />);

    // Branch label visible initially
    expect(screen.getByText("Event Logs")).toBeTruthy();

    // Children not visible initially (openByDefault=false)
    expect(screen.queryByText("a.evtx")).toBeNull();

    // Click to expand
    clickTreeItem("Event Logs");
    expect(screen.getByText("a.evtx")).toBeTruthy();
    expect(screen.getByText("b.evtx")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy(); // badge sum on branch

    // Click to collapse
    clickTreeItem("Event Logs");
    expect(screen.queryByText("a.evtx")).toBeNull();
  });

  it("highlights the leaf matching activePath", async () => {
    const onSelect = vi.fn();
    render(
      <FileTree items={[leaf, branch]} activePath="a.evtx" onSelect={onSelect} />,
    );

    // Active leaf should be visible because selection effect opens parents
    const leafEl = await screen.findByText("a.evtx");
    expect(leafEl).toBeTruthy();

    // Navigate up: text span -> flex span -> renderer div (which has className)
    const rendererDiv = leafEl.parentElement?.parentElement;
    expect(rendererDiv?.className).toContain("bg-accent");
    expect(rendererDiv?.className).toContain("text-accent-foreground");
    expect(rendererDiv?.className).toContain("font-medium");
  });

  it("renders search input that filters items", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[leaf, branch]} onSelect={onSelect} />);

    const searchInput = screen.getByPlaceholderText("Search sources...");
    expect(searchInput).toBeTruthy();

    // Type search query matching leaf path
    fireEvent.change(searchInput, { target: { value: "data.csv" } });
    expect(screen.getByText("data.csv")).toBeTruthy();
    // Branch without matching label/children should be filtered out
    expect(screen.queryByText("Event Logs")).toBeFalsy();
  });

  it("shows empty state when search matches nothing", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[leaf]} onSelect={onSelect} />);

    const searchInput = screen.getByPlaceholderText("Search sources...");
    fireEvent.change(searchInput, { target: { value: "zzzzz" } });

    expect(screen.getByText(/No sources match/)).toBeTruthy();
  });

  it("renders leaf items with file icon SVG element", () => {
    const onSelect = vi.fn();
    const { container } = render(<FileTree items={[leaf]} onSelect={onSelect} />);

    // FileSheetIcon renders an SVG with <path d^="M15 2H6...">
    const svg = container.querySelector('svg path[d^="M15 2H6"]');
    expect(svg).toBeTruthy();
  });

  it("renders branch header with chevron arrow SVG", () => {
    const onSelect = vi.fn();
    const { container } = render(<FileTree items={[branch]} onSelect={onSelect} />);

    // ChevronArrow renders an SVG with <polyline points="9 18 15 12 9 6" />
    const chevron = container.querySelector('svg polyline[points="9 18 15 12 9 6"]');
    expect(chevron).toBeTruthy();
  });

  it("renders badge on items", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[leaf]} onSelect={onSelect} />);

    // Leaf has badge: 3
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("renders branch badge as sum of children badges", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[branch]} onSelect={onSelect} />);

    // Branch has badge: 7 (pre-computed sum of 2 + 5)
    expect(screen.getByText("7")).toBeTruthy();
  });

  it("navigates multi-level tree hierarchy", () => {
    const onSelect = vi.fn();
    const deepBranch: TreeNode = {
      module: "test",
      label: "Level 1",
      type: "branch",
      badge: 1,
      children: [
        {
          module: "test",
          label: "Level 2",
          type: "branch",
          badge: 1,
          children: [
            {
              module: "test",
              label: "Level 3",
              type: "leaf",
              path: "deep/file.txt",
              badge: 1,
            },
          ],
        },
      ],
    };

    render(<FileTree items={[deepBranch]} onSelect={onSelect} />);

    // Root branch visible, children hidden
    expect(screen.getByText("Level 1")).toBeTruthy();
    expect(screen.queryByText("Level 2")).toBeNull();

    // Expand Level 1 (branch toggle)
    clickTreeItem("Level 1");
    expect(screen.getByText("Level 2")).toBeTruthy();
    expect(screen.queryByText("file.txt")).toBeNull();

    // Expand Level 2 (branch toggle)
    clickTreeItem("Level 2");
    expect(screen.getByText("file.txt")).toBeTruthy();

    // Click leaf triggers onSelect
    clickTreeItem("file.txt");
    expect(onSelect).toHaveBeenCalledWith(deepBranch.children![0].children![0]);
  });

  it("opens ancestors of activePath on mount", async () => {
    const onSelect = vi.fn();
    const deepBranch: TreeNode = {
      module: "test",
      label: "Root",
      type: "branch",
      badge: 0,
      children: [
        {
          module: "test",
          label: "Middle",
          type: "branch",
          badge: 0,
          children: [
            {
              module: "test",
              label: "Target",
              type: "leaf",
              path: "root/middle/target.txt",
              badge: 5,
            },
          ],
        },
      ],
    };

    render(
      <FileTree
        items={[deepBranch]}
        activePath="root/middle/target.txt"
        onSelect={onSelect}
      />,
    );

    // Deep leaf should be visible without any user clicks
    // (selection effect opens all ancestors)
    expect(await screen.findByText("target.txt")).toBeTruthy();

    // Intermediate branches should also be visible
    expect(screen.getByText("Middle")).toBeTruthy();
    expect(screen.getByText("Root")).toBeTruthy();

    // The deep leaf should be highlighted
    const leafEl = screen.getByText("target.txt");
    const rendererDiv = leafEl.parentElement?.parentElement;
    expect(rendererDiv?.className).toContain("bg-accent");
  });

  it("does not fire onSelect when clicking a branch", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[branch]} onSelect={onSelect} />);

    clickTreeItem("Event Logs");
    // Branch click should toggle, not fire onSelect
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("filters by label text in addition to file name", () => {
    const onSelect = vi.fn();
    render(<FileTree items={[leaf, branch]} onSelect={onSelect} />);

    const searchInput = screen.getByPlaceholderText("Search sources...");
    // Search by branch label
    fireEvent.change(searchInput, { target: { value: "Event" } });
    expect(screen.getByText("Event Logs")).toBeTruthy();
    // Leaf with label "CSV" does not match
    expect(screen.queryByText("data.csv")).toBeFalsy();
  });
});
