import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { RootContent } from "mdast";

const cache = new Map<string, string>();

function blocks(nodes: readonly RootContent[], out: string[]): void {
  for (const node of nodes) {
    if (node.type === "code" || node.type === "html" || node.type === "thematicBreak" || node.type === "definition") continue;
    if (node.type === "list" || node.type === "blockquote") { blocks(node.children as RootContent[], out); continue; }
    if (node.type === "listItem") { blocks(node.children as RootContent[], out); continue; }
    // Each written line is its own piece, so "line one\nline two" does not read as one run-on sentence.
    for (const line of toString(node, { includeImageAlt: false }).split(/\n+/u)) {
      const text = line.replace(/\s+/gu, " ").trim();
      if (text) out.push(text);
    }
  }
}

const sentenceEnd = /[.!?;:。！？；：…]$/u;

function join(parts: readonly string[]): string {
  return parts.reduce((text, part) => text === "" ? part : text + (sentenceEnd.test(text) ? " " : " · ") + part, "");
}

/**
 * One-line reading text for a Markdown message preview: headings, list markers, emphasis and
 * code fences are dropped; lines and list items are joined with " · " unless the previous one
 * already ends a sentence. Falls back to the source text.
 */
export function plainText(markdown: string): string {
  const hit = cache.get(markdown);
  if (hit !== undefined) return hit;
  let result: string;
  try {
    const tree = fromMarkdown(markdown);
    const parts: string[] = [];
    blocks(tree.children, parts);
    // A heading followed by body text is a label; keep it only when it is all there is.
    const headings = new Set(tree.children.filter((node) => node.type === "heading")
      .map((node) => toString(node).replace(/\s+/gu, " ").trim()));
    const body = parts.filter((part) => !headings.has(part));
    result = join(body.length > 0 ? body : parts);
  } catch {
    result = markdown.replace(/\s+/gu, " ").trim();
  }
  if (cache.size > 200) cache.clear();
  cache.set(markdown, result);
  return result;
}
