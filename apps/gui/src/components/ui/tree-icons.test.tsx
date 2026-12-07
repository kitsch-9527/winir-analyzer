import { render } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { ChevronArrow, FolderOpenIcon, FolderClosedIcon, FileSheetIcon } from "./tree-icons";

describe("ChevronArrow", () => {
  it("renders polyline triangle arrow with correct points", () => {
    const { container } = render(<ChevronArrow open={false} />);
    const polyline = container.querySelector("polyline");
    expect(polyline?.getAttribute("points")).toBe("9 18 15 12 9 6");
  });

  it("has className with rotate-90 when open=true", () => {
    const { container } = render(<ChevronArrow open={true} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("class")).toContain("rotate-90");
  });

  it("includes transition-transform duration-150 in className", () => {
    const { container } = render(<ChevronArrow open={false} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("class")).toContain("transition-transform duration-150");
  });
});

describe("FolderOpenIcon", () => {
  it("renders M20 20a2... path", () => {
    const { container } = render(<FolderOpenIcon />);
    const paths = container.querySelectorAll("path");
    const hasMainPath = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    );
    expect(hasMainPath).toBe(true);
  });

  it("renders M2 10h20 inner line path", () => {
    const { container } = render(<FolderOpenIcon />);
    const paths = container.querySelectorAll("path");
    const hasInnerLine = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M2 10h20",
    );
    expect(hasInnerLine).toBe(true);
  });

  it("renders exactly 2 path elements", () => {
    const { container } = render(<FolderOpenIcon />);
    expect(container.querySelectorAll("path")).toHaveLength(2);
  });
});

describe("FolderClosedIcon", () => {
  it("renders M20 20a2... path", () => {
    const { container } = render(<FolderClosedIcon />);
    const paths = container.querySelectorAll("path");
    const hasMainPath = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    );
    expect(hasMainPath).toBe(true);
  });

  it("does NOT render M2 10h20 inner line", () => {
    const { container } = render(<FolderClosedIcon />);
    const paths = container.querySelectorAll("path");
    const hasInnerLine = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M2 10h20",
    );
    expect(hasInnerLine).toBe(false);
  });

  it("renders exactly 1 path element", () => {
    const { container } = render(<FolderClosedIcon />);
    expect(container.querySelectorAll("path")).toHaveLength(1);
  });
});

describe("FileSheetIcon", () => {
  it("renders M15 2H6... path", () => {
    const { container } = render(<FileSheetIcon />);
    const paths = container.querySelectorAll("path");
    const hasMainPath = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    );
    expect(hasMainPath).toBe(true);
  });

  it("renders M14 2v4... right-angle path", () => {
    const { container } = render(<FileSheetIcon />);
    const paths = container.querySelectorAll("path");
    const hasCornerPath = Array.from(paths).some(
      (p) => p.getAttribute("d") === "M14 2v4a2 2 0 0 0 2 2h4",
    );
    expect(hasCornerPath).toBe(true);
  });

  it("renders exactly 2 path elements", () => {
    const { container } = render(<FileSheetIcon />);
    expect(container.querySelectorAll("path")).toHaveLength(2);
  });
});

describe("SVG class conventions", () => {
  it("all icons use h-4 w-4 shrink-0", () => {
    for (const el of [
      <ChevronArrow open={false} />,
      <FolderOpenIcon />,
      <FolderClosedIcon />,
      <FileSheetIcon />,
    ]) {
      const { container } = render(el);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("class")).toContain("h-4 w-4 shrink-0");
    }
  });

  it("all icons use text-muted-foreground", () => {
    for (const el of [
      <ChevronArrow open={false} />,
      <FolderOpenIcon />,
      <FolderClosedIcon />,
      <FileSheetIcon />,
    ]) {
      const { container } = render(el);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("class")).toContain("text-muted-foreground");
    }
  });

  it("FileSheetIcon additionally uses text-muted-foreground/50", () => {
    const { container } = render(<FileSheetIcon />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("class")).toContain("text-muted-foreground/50");
  });
});
