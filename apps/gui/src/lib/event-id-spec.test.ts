import { describe, expect, it } from "vitest";
import {
  isEventIdSpecError,
  parseEventIdSpec,
} from "./event-id-spec";

describe("parseEventIdSpec", () => {
  it("parses mixed include/exclude terms (mirror of Rust tests)", () => {
    const r = parseEventIdSpec("1,3,5-99,-76,-100-200");
    expect(isEventIdSpecError(r)).toBe(false);
    if (!isEventIdSpecError(r)) {
      expect(r.includeIds).toEqual([1, 3]);
      expect(r.includeRanges).toEqual([[5, 99]]);
      expect(r.excludeIds).toEqual([76]);
      expect(r.excludeRanges).toEqual([[100, 200]]);
    }
  });

  it("treats empty/blank input as no filter", () => {
    const empty = parseEventIdSpec("");
    expect(isEventIdSpecError(empty)).toBe(false);
    if (!isEventIdSpecError(empty)) {
      expect(empty).toEqual({
        includeIds: [], includeRanges: [], excludeIds: [], excludeRanges: [],
      });
    }
    const blank = parseEventIdSpec("   ");
    expect(isEventIdSpecError(blank)).toBe(false);
    if (!isEventIdSpecError(blank)) {
      expect(blank.includeIds).toEqual([]);
    }
  });

  it("supports exclude-only specs", () => {
    const r = parseEventIdSpec("-76");
    expect(isEventIdSpecError(r)).toBe(false);
    if (!isEventIdSpecError(r)) {
      expect(r.excludeIds).toEqual([76]);
      expect(r.includeIds).toEqual([]);
    }
  });

  it("rejects invalid input with readable errors", () => {
    expect(isEventIdSpecError(parseEventIdSpec("8233-"))).toBe(true);
    expect((parseEventIdSpec("8233-") as { error: string }).error).toContain("范围两端必填");
    expect(isEventIdSpecError(parseEventIdSpec("-99-5"))).toBe(true);
    expect(isEventIdSpecError(parseEventIdSpec("1,,2"))).toBe(true);
    expect(isEventIdSpecError(parseEventIdSpec("abc"))).toBe(true);
    expect(isEventIdSpecError(parseEventIdSpec("99999999999"))).toBe(true);
  });

  it("rejects too many terms", () => {
    const s = Array.from({ length: 129 }, (_, i) => i).join(",");
    expect(isEventIdSpecError(parseEventIdSpec(s))).toBe(true);
  });
});
