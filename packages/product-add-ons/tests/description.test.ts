import { expect, it } from "vite-plus/test";
import { addOnDescriptionText, parseAddOnDescription } from "../src/description.ts";

it("preserves safe formatting and links without exposing attributes or active content", () => {
  const nodes = parseAddOnDescription(
    '<p onclick="alert(1)">Gift <strong>wrap</strong><br><a href="https://example.com/help" target="_blank">Help</a></p>' +
      "<script>alert(1)</script><svg><script>evil()</script></svg><img src=x onerror=evil()>" +
      '<a href="jav&#x61;script:alert(1)">Unsafe</a><a href="//evil.example">Other</a>',
  );
  expect(nodes).toEqual([
    {
      type: "element",
      tag: "p",
      children: [
        { type: "text", text: "Gift " },
        { type: "element", tag: "strong", children: [{ type: "text", text: "wrap" }] },
        { type: "element", tag: "br", children: [] },
        {
          type: "element",
          tag: "a",
          href: "https://example.com/help",
          children: [{ type: "text", text: "Help" }],
        },
      ],
    },
    { type: "element", tag: "a", children: [{ type: "text", text: "Unsafe" }] },
    { type: "element", tag: "a", children: [{ type: "text", text: "Other" }] },
  ]);
  expect(addOnDescriptionText(nodes)).toBe("Gift wrap\nHelp\nUnsafeOther");
});

it("bounds markup and handles malformed or unsupported elements as text", () => {
  expect(parseAddOnDescription("x".repeat(4097))).toEqual([]);
  expect(addOnDescriptionText(parseAddOnDescription("<span>One &amp; two"))).toBe("One & two");
  expect(parseAddOnDescription('<a href="/help">Local</a>')).toMatchObject([
    { type: "element", tag: "a", href: "/help" },
  ]);
  expect(
    JSON.stringify(parseAddOnDescription('<iframe src="/evil">hidden</iframe>')),
  ).not.toContain("hidden");
});
