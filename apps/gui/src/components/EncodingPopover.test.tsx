import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { EncodingPopover } from "./EncodingPopover";

describe("EncodingPopover", () => {
  it("shows current encoding on trigger", () => {
    render(
      <EncodingPopover
        currentEncoding="GBK"
        confidence={85}
        onEncodingChange={() => {}}
      />,
    );
    expect(screen.getByText("GBK")).toBeTruthy();
  });

  it("shows confidence label when opened", () => {
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={100}
        onEncodingChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("UTF-8"));
    expect(screen.getByText(/BOM 确定/)).toBeTruthy();
  });

  it("calls onEncodingChange when a new encoding is selected", () => {
    const onChange = vi.fn();
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={100}
        onEncodingChange={onChange}
      />,
    );
    fireEvent.click(screen.getByText("UTF-8"));
    fireEvent.click(screen.getByText("GBK"));
    expect(onChange).toHaveBeenCalledWith("GBK");
  });

  it("shows confidence label for low confidence", () => {
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={0}
        onEncodingChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("UTF-8"));
    expect(screen.getByText(/文件过小/)).toBeTruthy();
  });

  it("shows check icon on current encoding", () => {
    render(
      <EncodingPopover
        currentEncoding="Shift_JIS"
        confidence={85}
        onEncodingChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("Shift_JIS"));
    const checkIcons = screen.getAllByRole("button").filter(
      (btn) => btn.querySelector("svg"),
    );
    expect(checkIcons.length).toBeGreaterThan(0);
  });
});
