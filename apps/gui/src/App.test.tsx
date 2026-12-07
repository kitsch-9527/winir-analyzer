import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import App from "./App";

// Mock the lazy-loaded route components
vi.mock("~/routes/index", () => ({
  default: () => <div>Index Page</div>,
}));

vi.mock("~/routes/data", () => ({
  default: () => <div>Data Page</div>,
}));

describe("App", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders without crashing", async () => {
    render(<App />);

    // Wait for the Suspense fallback to resolve
    expect(await screen.findByText("Index Page")).toBeTruthy();
  });
});
