import { parseFragment } from "parse5";

export type AddOnDescriptionTag =
  | "p"
  | "br"
  | "strong"
  | "em"
  | "b"
  | "i"
  | "ul"
  | "ol"
  | "li"
  | "code"
  | "a";
export type AddOnDescriptionNode =
  | { type: "text"; text: string }
  | {
      type: "element";
      tag: AddOnDescriptionTag;
      href?: string;
      children: Array<AddOnDescriptionNode>;
    };

const allowed = new Set<string>([
  "p",
  "br",
  "strong",
  "em",
  "b",
  "i",
  "ul",
  "ol",
  "li",
  "code",
  "a",
]);
function isDescriptionTag(value: string): value is AddOnDescriptionTag {
  return allowed.has(value);
}
const discarded = new Set([
  "script",
  "style",
  "iframe",
  "template",
  "noscript",
  "svg",
  "math",
  "object",
]);

function safeHref(value: string | undefined) {
  if (
    !value ||
    Array.from(value).some(
      (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === "\\",
    )
  ) {
    return undefined;
  }
  if (value.startsWith("/") && !value.startsWith("//")) {
    return value;
  }
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.href.length <= 1000
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** Convert merchant HTML to a bounded tree of safe text and formatting elements. */
export function parseAddOnDescription(html: string): Array<AddOnDescriptionNode> {
  if (html.length > 4096) {
    return [];
  }
  const fragment = parseFragment(html);
  let remaining = 200;
  type Node = (typeof fragment.childNodes)[number];
  function convert(nodes: ReadonlyArray<Node>, depth: number): Array<AddOnDescriptionNode> {
    if (depth > 12) {
      return [];
    }
    return nodes.flatMap((node): Array<AddOnDescriptionNode> => {
      if (--remaining < 0) {
        return [];
      }
      if (node.nodeName === "#text" && "value" in node) {
        return [{ type: "text", text: node.value }];
      }
      if (!("tagName" in node) || !("childNodes" in node)) {
        return [];
      }
      if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || discarded.has(node.tagName)) {
        return [];
      }
      const children = convert(node.childNodes, depth + 1);
      if (!isDescriptionTag(node.tagName)) {
        return children;
      }
      const tag = node.tagName;
      const href =
        tag === "a" ? safeHref(node.attrs.find(({ name }) => name === "href")?.value) : undefined;
      return [{ type: "element", tag, ...(href ? { href } : null), children }];
    });
  }
  return convert(fragment.childNodes, 0);
}

export function addOnDescriptionText(nodes: ReadonlyArray<AddOnDescriptionNode>): string {
  function text(children: ReadonlyArray<AddOnDescriptionNode>): string {
    return children
      .map((node) => {
        if (node.type === "text") {
          return node.text;
        }
        if (node.tag === "br") {
          return "\n";
        }
        const content = text(node.children);
        return node.tag === "p" || node.tag === "li" ? content + "\n" : content;
      })
      .join("");
  }
  return text(nodes).trim();
}
