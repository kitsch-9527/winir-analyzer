import { describe, expect, it } from "vitest";
import { reindentXml } from "./xml-format";

describe("reindentXml", () => {
  it("reindents nested tags to 2-space depth", () => {
    expect(reindentXml("<A><B><C/></B></A>")).toBe("<A>\n  <B>\n    <C/>\n  </B>\n</A>");
  });

  it("keeps short text inline with its tag", () => {
    expect(reindentXml("<EventID>41</EventID>")).toBe("<EventID>41</EventID>");
    expect(reindentXml("<System><EventID>41</EventID><Level>2</Level></System>")).toBe(
      "<System>\n  <EventID>41</EventID>\n  <Level>2</Level>\n</System>",
    );
  });

  it("does not inline when close tag name differs", () => {
    expect(reindentXml("<A>x</B>")).toBe("<A>\n  x\n</B>");
  });

  it("keeps long text on its own line", () => {
    const long = "x".repeat(121);
    expect(reindentXml(`<A>${long}</A>`)).toBe(`<A>\n  ${long}\n</A>`);
  });

  it("survives > inside attribute values", () => {
    expect(reindentXml('<A><B Name="x>y">1</B></A>')).toBe(
      '<A>\n  <B Name="x>y">1</B>\n</A>',
    );
  });

  it("keeps self-closing tags with attributes on one line", () => {
    expect(reindentXml('<A><Provider Name="Kernel-Power" Guid="{g}"/></A>')).toBe(
      '<A>\n  <Provider Name="Kernel-Power" Guid="{g}"/>\n</A>',
    );
  });

  it("collapses whitespace inside comments", () => {
    expect(reindentXml("<A><!-- c1\n   c2 --></A>")).toBe("<A>\n  <!-- c1 c2 -->\n</A>");
  });

  it("skips whitespace-only text nodes", () => {
    expect(reindentXml("<A>\n   <B/>\n</A>")).toBe("<A>\n  <B/>\n</A>");
  });

  it("never produces negative depth on stray close tags", () => {
    expect(reindentXml("</A><B/>")).toBe("</A>\n<B/>");
  });

  it("returns non-tag input trimmed", () => {
    expect(reindentXml("  plain text ")).toBe("plain text");
    expect(reindentXml("")).toBe("");
  });

  it("returns malformed unclosed tag as-is", () => {
    expect(reindentXml("<A>")).toBe("<A>");
  });

  it("keeps <?xml prolog as its own first line", () => {
    expect(reindentXml('<?xml version="1.0"?><A><B/></A>')).toBe(
      '<?xml version="1.0"?>\n<A>\n  <B/>\n</A>',
    );
  });
});
