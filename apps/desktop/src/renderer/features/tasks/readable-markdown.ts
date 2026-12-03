/** Small, inert Markdown extension for ordinary pasted prose. Never visits code, HTML or links. */
interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

function text(value: string): MarkdownNode { return { type: "text", value }; }
function splitLines(value: string): MarkdownNode[] {
  const lines = value.split("\n");
  return lines.flatMap((line, index) => index === 0 ? [text(line)] : [{ type: "break" }, text(line)]);
}

function urlEnd(candidate: string): string {
  let result = candidate.replace(/[.,;:!?，。；：！？、]+$/u, "");
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
    while (result.endsWith(close) && result.split(close).length > result.split(open).length) {
      result = result.slice(0, -1);
    }
  }
  return result;
}

function readableText(value: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let offset = 0;
  for (const match of value.matchAll(/https?:\/\/[^\s<>\u0000-\u001f]+/gu)) {
    const start = match.index;
    const address = urlEnd(match[0]);
    if (address.length > 4_096) continue;
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    } catch { continue; }
    nodes.push(...splitLines(value.slice(offset, start)));
    nodes.push({ type: "link", url: address, children: [text(address)] });
    offset = start + address.length;
  }
  nodes.push(...splitLines(value.slice(offset)));
  return nodes;
}

export function readableMarkdown() {
  return (tree: unknown): void => {
    const visit = (node: MarkdownNode): void => {
      if (["code", "inlineCode", "html", "link", "linkReference", "image", "imageReference", "definition"].includes(node.type)) return;
      if (node.children === undefined) return;
      node.children = node.children.flatMap(child => {
        if (child.type === "text") return readableText(child.value ?? "");
        visit(child);
        return [child];
      });
    };
    visit(tree as MarkdownNode);
  };
}
