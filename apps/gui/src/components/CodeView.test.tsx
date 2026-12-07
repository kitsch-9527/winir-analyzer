import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CodeView } from "./CodeView";

const writeText = vi.fn(() => Promise.resolve());

describe("CodeView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fiveLines = ["<A>", "  <B/>", "</A>"].join("\n");

  it("renders line numbers and default label", () => {
    render(<CodeView code={fiveLines} language="markup" />);
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("3 行")).toBeTruthy();
  });

  it("copies the full (untruncated) text via the copy button", async () => {
    render(<CodeView code={fiveLines} language="markup" label="raw_xml" />);
    fireEvent.click(screen.getByText("⧉ 复制"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(fiveLines));
    expect(await screen.findByText("✓ 已复制")).toBeTruthy();
  });

  it("truncates beyond maxLines and shows a notice, copy still exports full text", async () => {
    const tenLines = Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join("\n");
    render(<CodeView code={tenLines} language="json" maxLines={4} />);
    expect(screen.getByText(/已截断/)).toBeTruthy();
    expect(screen.queryByText("line5")).toBeNull();
    fireEvent.click(screen.getByText("⧉ 复制"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(tenLines));
  });

  it("renders json language without crashing", () => {
    render(<CodeView code={'{\n  "k": 1\n}'} language="json" />);
    expect(screen.getByText(/"k"/)).toBeTruthy();
  });
});
