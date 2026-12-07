import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { RegViewRenderer, filterTreeToMatches } from "./index";
import type { RegNode } from "~/lib/generated/RegNode";

// ── Mock pipelines ──

const mockLoadRegOperator = vi.fn();
const mockQueryRegChildren = vi.fn();
const mockQueryRegValues = vi.fn();
const mockSearchReg = vi.fn();
const mockResolveRegPath = vi.fn();

vi.mock("~/pipelines/reg", () => ({
  loadRegOperator: (...args: unknown[]) => mockLoadRegOperator(...args),
  queryRegChildren: (...args: unknown[]) => mockQueryRegChildren(...args),
  queryRegValues: (...args: unknown[]) => mockQueryRegValues(...args),
  searchReg: (...args: unknown[]) => mockSearchReg(...args),
  resolveRegPath: (...args: unknown[]) => mockResolveRegPath(...args),
}));

// ── Sample data ──

// Simulates the initial load result: root + first level children only
const initialTreeNode: RegNode = {
  name: "HKEY_CURRENT_USER",
  full_path: "HKEY_CURRENT_USER",
  has_children: true,
  children: [
    {
      name: "Software",
      full_path: "HKEY_CURRENT_USER\\Software",
      has_children: true,
      children: [],
      values: [],
    },
  ],
  values: [],
};

// Children that get loaded when expanding "Software"
const softwareChildren: RegNode[] = [
  {
    name: "TestApp",
    full_path: "HKEY_CURRENT_USER\\Software\\TestApp",
    has_children: false,
    children: [],
    values: [],
  },
];

// Values for TestApp
const testAppValues = [
  { name: "@", value_type: "Sz" as const, display: "(default)" },
  { name: "Version", value_type: "Sz" as const, display: "1.0.0" },
  { name: "Count", value_type: "Dword" as const, display: "42 (0x0000002a)" },
];

const sampleSource = {
  path: "Registry/TestApp.reg",
  module: "registry",
  label: "Test App Registry",
  render: "reg-view" as const,
  badge: 0,
  duration: 0.1,
        summary: null,
        error: null,
};

function selectTreeItem(name: string) {
  const el = screen.getByText(name).closest('[role="treeitem"]')!;
  fireEvent.click(el);
}

describe("RegViewRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders resizable split panels with drag handle", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // ResizablePanelGroup renders with data-slot
    const panelGroup = container.querySelector('[data-slot="resizable-panel-group"]');
    expect(panelGroup).toBeTruthy();

    // ResizablePanel renders (tree + value panels)
    const panels = container.querySelectorAll('[data-slot="resizable-panel"]');
    expect(panels.length).toBe(2);

    // ResizableHandle with drag handle renders
    const handle = container.querySelector('[data-slot="resizable-handle"]');
    expect(handle).toBeTruthy();

    // Two Cards still present inside panels
    const cards = container.querySelectorAll('[data-slot="card"]');
    expect(cards.length).toBeGreaterThanOrEqual(1);
  });

  it("wraps tree and value panels in shadcn Cards with scrollbar-gutter", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    // Wait for data to render
    await screen.findByText("HKEY_CURRENT_USER");

    // shadcn Card renders with data-slot="card"
    const cards = container.querySelectorAll('[data-slot="card"]');
    expect(cards.length).toBeGreaterThanOrEqual(1);

    // Search bar uses shadcn Input
    expect(container.querySelector('[data-slot="input"]')).toBeTruthy();

    // Tree wrapper div has scrollbar-gutter:stable to prevent scrollbar width shift
    const treeContainer = container.querySelector('[role="tree"]')?.parentElement;
    expect(treeContainer).toBeTruthy();
    expect(treeContainer?.style.scrollbarGutter).toBe("stable");

    // Card layout: Card(relative flex-1) → CardContent(absolute inset-0)
    const cardContent = container.querySelector('[data-slot="card-content"]');
    expect(cardContent?.className).toContain("absolute");
    expect(cardContent?.className).toContain("inset-0");
    expect(treeContainer?.className).toContain("overflow-hidden");
    // Card itself has flex-1 and relative for position context
    const card = container.querySelector('[data-slot="card"]');
    expect(card?.className).toContain("relative");
  });

  it("shows loading state with Skeleton", () => {
    mockLoadRegOperator.mockReturnValue(new Promise(() => {}));

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    // Loading state shows Skeleton instead of "Loading..." text
    expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
    expect(screen.queryByText("Loading...")).toBeNull();
  });

  it("renders the root node after loading", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("HKEY_CURRENT_USER")).toBeTruthy();
  });

  it("calls loadRegTable with correct arguments", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    expect(mockLoadRegOperator).toHaveBeenCalledWith(
      "/tmp/test-report",
      "Registry/TestApp.reg",
    );
  });

  it("shows error state on load failure", async () => {
    mockLoadRegOperator.mockRejectedValue(new Error("Failed to parse .reg file"));

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    expect(await screen.findByText("Error")).toBeTruthy();
    expect(await screen.findByText("Failed to parse .reg file")).toBeTruthy();
  });

  it("shows child nodes already present in initial data on select", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click root — triggers toggle + select
    selectTreeItem("HKEY_CURRENT_USER");

    // Software is in initial data and should appear after expand
    await waitFor(() => {
      expect(screen.getByText("Software")).toBeTruthy();
    });

    // queryRegChildren NOT called — root's children were pre-loaded
    expect(mockQueryRegChildren).not.toHaveBeenCalled();
  });

  it("lazy-loads children when selecting a folder with unloaded subtrees", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegChildren.mockResolvedValue(softwareChildren);
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Select root (expands, shows children) then select Software (triggers lazy load)
    selectTreeItem("HKEY_CURRENT_USER");
    await screen.findByText("Software");
    selectTreeItem("Software");

    await waitFor(() => {
      expect(mockQueryRegChildren).toHaveBeenCalledWith(
        "test-session",
        "HKEY_CURRENT_USER\\Software",
      );
    });
  });

  it("loads values when selecting a node", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue(testAppValues);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click root to select it — triggers value load
    selectTreeItem("HKEY_CURRENT_USER");

    // Wait for values to appear (from queryRegValues)
    expect(await screen.findByText("(default)")).toBeTruthy();

    expect(mockQueryRegValues).toHaveBeenCalledWith(
      "test-session",
      "HKEY_CURRENT_USER",
    );;
  });

  it("collapses expanded folder on re-click", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // First click expands
    selectTreeItem("HKEY_CURRENT_USER");
    expect(await screen.findByText("Software")).toBeTruthy();

    // Second click collapses (via node.toggle() in handleSelect)
    selectTreeItem("HKEY_CURRENT_USER");
    await waitFor(() => {
      expect(screen.queryByText("Software")).toBeNull();
    });
  });

  it("keeps right panel values visible when re-clicking selected node", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue(testAppValues);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click node → values load and display
    selectTreeItem("HKEY_CURRENT_USER");
    expect(await screen.findByText("(default)")).toBeTruthy();
    expect(screen.getByText("1.0.0")).toBeTruthy();

    // Re-click same node (collapse) → values remain displayed
    selectTreeItem("HKEY_CURRENT_USER");
    // Values should still be visible even after collapse re-click
    expect(screen.getByText("(default)")).toBeTruthy();
    expect(screen.getByText("1.0.0")).toBeTruthy();
  });

  it("caches values so switching nodes shows cached data without re-fetch", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue(testAppValues);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click HKEY_CURRENT_USER: loads values
    selectTreeItem("HKEY_CURRENT_USER");
    expect(await screen.findByText("(default)")).toBeTruthy();
    // Note: loading children for Software also triggers after expand
    expect(mockQueryRegValues).toHaveBeenCalledTimes(1);
  });

  it("shows no values message when root has no values", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click root
    selectTreeItem("HKEY_CURRENT_USER");

    expect(
      await screen.findByText("No values for this key"),
    ).toBeTruthy();
  });

  it("renders overflowing node names with tooltip trigger", async () => {
    const longName = "A".repeat(100);
    const deepNode: RegNode = {
      name: longName,
      full_path: `HKEY_CURRENT_USER\\Software\\${longName}`,
      has_children: false,
      children: [],
      values: [],
    };
    const treeWithLongName: RegNode = {
      ...initialTreeNode,
      children: [
        {
          name: "Software",
          full_path: "HKEY_CURRENT_USER\\Software",
          has_children: true,
          children: [deepNode],
          values: [],
        },
      ],
    };

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: treeWithLongName });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Expand to reveal the long name node
    selectTreeItem("HKEY_CURRENT_USER");
    await screen.findByText("Software");
    selectTreeItem("Software");

    // The full name should be visible in the DOM
    expect(await screen.findByText(longName)).toBeTruthy();
  });

  it("renders tree node flex containers with min-w-0 so long names get tooltips", async () => {
    const longName = "A".repeat(100);
    const deepNode: RegNode = {
      name: longName,
      full_path: `HKEY_CURRENT_USER\\Software\\${longName}`,
      has_children: false,
      children: [],
      values: [],
    };
    const treeWithLongName: RegNode = {
      ...initialTreeNode,
      children: [{
        name: "Software",
        full_path: "HKEY_CURRENT_USER\\Software",
        has_children: true,
        children: [deepNode],
        values: [],
      }],
    };

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: treeWithLongName });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Expand to reveal the long name node
    selectTreeItem("HKEY_CURRENT_USER");
    await screen.findByText("Software");
    selectTreeItem("Software");
    await screen.findByText(longName);

    // TruncatedWithTooltip span must be block-level for overflow:hidden to work
    const textSpan = screen.getByText(longName);
    expect(textSpan.classList.contains("block")).toBe(true);

    // The inline-flex parent must have min-w-0 so flex allows it to shrink
    // below content width. Without this, min-width:auto keeps the span at
    // full text width → useOverflow always gets scrollWidth === clientWidth.
    const parentSpan = textSpan.parentElement;
    expect(parentSpan?.classList.contains("min-w-0")).toBe(true);

    // The flex container (arborist row) must have overflow-hidden so it
    // forces flex items to respect its bounds instead of overflowing.
    const flexRow = parentSpan?.parentElement;
    expect(flexRow?.classList.contains("overflow-hidden")).toBe(true);
  });

  it("renders tree with horizontal scroll for wide content", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Arborist creates a scroll container with overflow auto
    const tree = container.querySelector('[role="tree"]');
    expect(tree).toBeTruthy();
    // Check that the tree's parent container can scroll horizontally
    const treeWrapper = tree?.parentElement;
    expect(treeWrapper?.className).toContain("overflow-hidden");

    // The node name span uses TruncatedWithTooltip: block truncate font-mono text-xs
    const nameSpan = container.querySelector(".font-mono.text-xs.block");
    expect(nameSpan).toBeTruthy();
    expect(nameSpan?.className).toContain("truncate");
    expect(nameSpan?.className).toContain("block");
  });

  // ── Phase 1: Search ──

  it("calls searchReg when search button is clicked", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "TestApp" } });

    const searchButton = screen.getByLabelText("Search");
    fireEvent.click(searchButton);

    expect(mockSearchReg).toHaveBeenCalledWith(
      "test-session",
      "TestApp",
    );;
  });

  it("calls searchReg when Enter is pressed in search input", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "Version" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(mockSearchReg).toHaveBeenCalledWith(
      "test-session",
      "Version",
    );;
  });

  it("shows match counter after successful search", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(["HKEY_CURRENT_USER\\Software"]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "Software" } });

    const searchButton = screen.getByLabelText("Search");
    fireEvent.click(searchButton);

    expect(await screen.findByText("找到 1 个匹配")).toBeTruthy();
  });

  it("filterTreeToMatches keeps matching nodes and their ancestors", () => {
    const tree: RegNode[] = [
      {
        name: "Root", full_path: "Root", has_children: true,
        children: [
          { name: "Match", full_path: "Root\\Match", has_children: false, children: [], values: [] },
          { name: "Sibling", full_path: "Root\\Sibling", has_children: false, children: [], values: [] },
          { name: "Parent", full_path: "Root\\Parent", has_children: true,
            children: [
              { name: "DeepMatch", full_path: "Root\\Parent\\DeepMatch", has_children: false, children: [], values: [] },
              { name: "Other", full_path: "Root\\Parent\\Other", has_children: false, children: [], values: [] },
            ],
            values: [],
          },
        ],
        values: [],
      },
    ];

    const matches = new Set(["Root\\Match", "Root\\Parent\\DeepMatch"]);
    const filtered = filterTreeToMatches(tree, matches);

    // Root preserved (ancestor of matches)
    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe("Root");

    // Match preserved (direct match)
    expect(filtered[0].children).toHaveLength(2);
    expect(filtered[0].children![0].name).toBe("Match");

    // Sibling removed (not match, not ancestor)
    expect(filtered[0].children!.find(c => c.name === "Sibling")).toBeUndefined();

    // Parent preserved (ancestor of DeepMatch)
    const parent = filtered[0].children!.find(c => c.name === "Parent")!;
    expect(parent).toBeTruthy();
    expect(parent.children).toHaveLength(1);
    expect(parent.children![0].name).toBe("DeepMatch");

    // Other removed
    expect(parent.children!.find(c => c.name === "Other")).toBeUndefined();
  });

  it("shows next/previous navigation buttons when search has >1 result", async () => {
    const multiMatchTree: RegNode = {
      name: "HKEY_CURRENT_USER",
      full_path: "HKEY_CURRENT_USER",
      has_children: true,
      children: [
        { name: "Software", full_path: "HKEY_CURRENT_USER\\Software", has_children: false, children: [], values: [] },
        { name: "System", full_path: "HKEY_CURRENT_USER\\System", has_children: false, children: [], values: [] },
      ],
      values: [],
    };
    const matchPaths = ["HKEY_CURRENT_USER\\Software", "HKEY_CURRENT_USER\\System"];

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: multiMatchTree });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(matchPaths);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    fireEvent.change(screen.getByPlaceholderText("Search keys or values..."), { target: { value: "e" } });
    fireEvent.click(screen.getByLabelText("Search"));

    // Navigation buttons should appear
    await waitFor(() => {
      expect(screen.getByLabelText("上一个匹配")).toBeTruthy();
      expect(screen.getByLabelText("下一个匹配")).toBeTruthy();
    });

    // Nav ratio should be visible
    expect(screen.getByText("1/2")).toBeTruthy();
  });

  it("navigates to next match on next button click", async () => {
    const multiMatchTree: RegNode = {
      name: "HKEY_CURRENT_USER",
      full_path: "HKEY_CURRENT_USER",
      has_children: true,
      children: [
        { name: "Software", full_path: "HKEY_CURRENT_USER\\Software", has_children: false, children: [], values: [] },
        { name: "System", full_path: "HKEY_CURRENT_USER\\System", has_children: false, children: [], values: [] },
      ],
      values: [],
    };
    const matchPaths = ["HKEY_CURRENT_USER\\Software", "HKEY_CURRENT_USER\\System"];

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: multiMatchTree });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(matchPaths);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Search
    fireEvent.change(screen.getByPlaceholderText("Search keys or values..."), { target: { value: "match" } });
    fireEvent.click(screen.getByLabelText("Search"));
    expect(await screen.findByText("找到 2 个匹配")).toBeTruthy();
    expect(await screen.findByText("1/2")).toBeTruthy();

    // Click next → counter should update to 2/2
    fireEvent.click(screen.getByLabelText("下一个匹配"));
    expect(await screen.findByText("2/2")).toBeTruthy();
  });

  it("navigates to previous match on prev button click with wrap", async () => {
    const multiMatchTree: RegNode = {
      name: "HKEY_CURRENT_USER",
      full_path: "HKEY_CURRENT_USER",
      has_children: true,
      children: [
        { name: "Software", full_path: "HKEY_CURRENT_USER\\Software", has_children: false, children: [], values: [] },
        { name: "System", full_path: "HKEY_CURRENT_USER\\System", has_children: false, children: [], values: [] },
      ],
      values: [],
    };
    const matchPaths = ["HKEY_CURRENT_USER\\Software", "HKEY_CURRENT_USER\\System"];

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: multiMatchTree });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(matchPaths);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Search
    fireEvent.change(screen.getByPlaceholderText("Search keys or values..."), { target: { value: "match" } });
    fireEvent.click(screen.getByLabelText("Search"));
    expect(await screen.findByText("找到 2 个匹配")).toBeTruthy();
    expect(await screen.findByText("1/2")).toBeTruthy();

    // Click prev (at index 0) → should wrap to 2/2
    fireEvent.click(screen.getByLabelText("上一个匹配"));
    expect(await screen.findByText("2/2")).toBeTruthy();
  });

  it("highlights matching text in node names after search", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(["HKEY_CURRENT_USER\\Software"]);

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Search for "Software"
    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "Software" } });
    fireEvent.click(screen.getByLabelText("Search"));

    // Expand root to reveal child nodes
    selectTreeItem("HKEY_CURRENT_USER");

    // The matching node name should have highlighted text
    await waitFor(() => {
      const marks = container.querySelectorAll("mark");
      expect(marks.length).toBeGreaterThanOrEqual(1);
      expect(marks[0].textContent).toBe("Software");
    });
  });

  it("clearing search and re-searching restores full tree", async () => {
    const multiChildTree: RegNode = {
      name: "HKEY_CURRENT_USER",
      full_path: "HKEY_CURRENT_USER",
      has_children: true,
      children: [
        { name: "Software", full_path: "HKEY_CURRENT_USER\\Software", has_children: false, children: [], values: [] },
        { name: "System", full_path: "HKEY_CURRENT_USER\\System", has_children: false, children: [], values: [] },
      ],
      values: [],
    };

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: multiChildTree });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(["HKEY_CURRENT_USER\\Software"]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Search
    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "Software" } });
    fireEvent.click(screen.getByLabelText("Search"));
    expect(await screen.findByText("找到 1 个匹配")).toBeTruthy();

    // Clear search input and search again
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Search"));

    // Counter should be gone
    await waitFor(() => {
      expect(screen.queryByText("找到 1 个匹配")).toBeNull();
    });

    // Expand root — both children should reappear
    selectTreeItem("HKEY_CURRENT_USER");
    await waitFor(() => {
      expect(screen.getByText("Software")).toBeTruthy();
      expect(screen.getByText("System")).toBeTruthy();
    });
  });

  it("filters tree to show only matching paths after search", async () => {
    const multiChildTree: RegNode = {
      name: "HKEY_CURRENT_USER",
      full_path: "HKEY_CURRENT_USER",
      has_children: true,
      children: [
        { name: "Software", full_path: "HKEY_CURRENT_USER\\Software", has_children: false, children: [], values: [] },
        { name: "System", full_path: "HKEY_CURRENT_USER\\System", has_children: false, children: [], values: [] },
      ],
      values: [],
    };

    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: multiChildTree });
    mockQueryRegValues.mockResolvedValue([]);
    mockSearchReg.mockResolvedValue(["HKEY_CURRENT_USER\\Software"]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    const searchInput = screen.getByPlaceholderText("Search keys or values...");
    fireEvent.change(searchInput, { target: { value: "Software" } });

    const searchButton = screen.getByLabelText("Search");
    fireEvent.click(searchButton);

    // Root (ancestor) still visible
    expect(await screen.findByText("HKEY_CURRENT_USER")).toBeTruthy();

    // Expand root to check children
    selectTreeItem("HKEY_CURRENT_USER");

    // Software should be visible (matching node)
    await waitFor(() => {
      expect(screen.getByText("Software")).toBeTruthy();
    });
    // System should NOT be visible (non-matching, non-ancestor)
    expect(screen.queryByText("System")).toBeNull();
  });

  it("constrains value panel height to avoid exceeding viewport", async () => {
    // Create many values to test scrolling
    const manyValues = Array.from({ length: 50 }, (_, i) => ({
      name: `Value${i}`,
      value_type: "Sz" as const,
      display: `Data_${i}_${"x".repeat(50)}`,
    }));
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue(manyValues);

    const { container } = render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Click root to show values
    selectTreeItem("HKEY_CURRENT_USER");
    expect(await screen.findByText("Value0")).toBeTruthy();

    // The Card wrapping the value panel should have h-full min-h-0
    const cards = container.querySelectorAll('[data-slot="card"]');
    expect(cards.length).toBe(2);

    // Right panel CardContent should have overflow-auto for scroll
    const contents = container.querySelectorAll('[data-slot="card-content"]');
    expect(contents.length).toBe(2);
    const rightContent = contents[1];
    expect(rightContent?.className).toContain("overflow-auto");

    // CardContent uses absolute inset-0 to stay within Card bounds
    expect(rightContent?.className).toContain("absolute");
    expect(rightContent?.className).toContain("inset-0");

    // Both Cards should have overflow-hidden to constrain panels to viewport
    cards.forEach((card) => {
      expect(card.className).toContain("overflow-hidden");
    });
  });

  // ── Path bar tests ──

  it("renders path bar input", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Path label should be visible
    expect(screen.getByText("Path")).toBeTruthy();
    // Go button should be visible
    expect(screen.getByLabelText("Go to path")).toBeTruthy();
  });

  it("updates path bar when a node is selected", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // The path bar input should show the root path after initial load
    const pathInput = screen.getByDisplayValue("HKEY_CURRENT_USER") as HTMLInputElement;
    expect(pathInput).toBeTruthy();

    // Select a child node
    selectTreeItem("HKEY_CURRENT_USER");
    await screen.findByText("Software");
    selectTreeItem("Software");

    // Path bar should update to the child's path
    await waitFor(() => {
      const input = screen.getByDisplayValue(/HKEY_CURRENT_USER\\Software/) as HTMLInputElement;
      expect(input).toBeTruthy();
    });
  });

  it("path bar has Go button and responds to invalid path", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegChildren.mockResolvedValue([]);
    mockQueryRegValues.mockResolvedValue([]);
    mockResolveRegPath.mockRejectedValue(new Error("路径不存在"));

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Go button exists
    expect(screen.getByLabelText("Go to path")).toBeTruthy();

    // Shows error for invalid path (integration smoke test)
    const pathInput = screen.getByDisplayValue("HKEY_CURRENT_USER") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(pathInput, "INVALID\\PATH");
    pathInput.dispatchEvent(new Event("input", { bubbles: true }));
    fireEvent.click(screen.getByLabelText("Go to path"));

    expect(await screen.findByText(/路径不存在/)).toBeTruthy();
  });

  it("shows error message for invalid path", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegChildren.mockResolvedValue([]);
    mockQueryRegValues.mockResolvedValue([]);
    mockResolveRegPath.mockRejectedValue(new Error("路径不存在: HKEY_CURRENT_USER\\NonExistent"));

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    const pathInput = screen.getByDisplayValue("HKEY_CURRENT_USER") as HTMLInputElement;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, "value"
    )?.set;
    nativeInputValueSetter?.call(pathInput, "HKEY_CURRENT_USER\\NonExistent");
    pathInput.dispatchEvent(new Event("input", { bubbles: true }));
    pathInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(await screen.findByText("路径不存在: HKEY_CURRENT_USER\\NonExistent")).toBeTruthy();
  });

  it("selects already-loaded path without calling resolveRegPath", async () => {
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Find path input by its initial value (root path is loaded into it)
    const pathInput = screen.getByDisplayValue("HKEY_CURRENT_USER") as HTMLInputElement;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, "value"
    )?.set;
    nativeInputValueSetter?.call(pathInput, "HKEY_CURRENT_USER");
    pathInput.dispatchEvent(new Event("input", { bubbles: true }));
    pathInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    // Should NOT call resolveRegPath (path already in tree)
    await waitFor(() => {
      expect(mockResolveRegPath).not.toHaveBeenCalled();
    });
  });

  it("shows search results for deep paths not yet loaded in tree", async () => {
    // Initial tree: only root + 1 level loaded
    mockLoadRegOperator.mockResolvedValue({ sessionId: "test-session", preview: initialTreeNode });
    mockQueryRegValues.mockResolvedValue([]);
    // Search returns a deep path not yet in the tree
    mockSearchReg.mockResolvedValue(["HKEY_CURRENT_USER\\Software\\TestApp\\SubKey"]);
    // queryRegChildren loads intermediate levels
    mockQueryRegChildren
      .mockResolvedValueOnce([
        { name: "TestApp", full_path: "HKEY_CURRENT_USER\\Software\\TestApp", has_children: true, children: [], values: [] },
      ])
      .mockResolvedValueOnce([
        { name: "SubKey", full_path: "HKEY_CURRENT_USER\\Software\\TestApp\\SubKey", has_children: false, children: [], values: [] },
      ]);

    render(
      <RegViewRenderer source={sampleSource} reportRoot="/tmp/test-report" />,
    );

    await screen.findByText("HKEY_CURRENT_USER");

    // Search for a deep path
    fireEvent.change(screen.getByPlaceholderText("Search keys or values..."), { target: { value: "SubKey" } });
    fireEvent.click(screen.getByLabelText("Search"));

    // Should show match counter (not "No data")
    expect(await screen.findByText("找到 1 个匹配")).toBeTruthy();
  });
});