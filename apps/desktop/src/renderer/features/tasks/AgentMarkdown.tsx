import { memo, useState, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import { copyText } from "../../platform/clipboard.js";
import { notify } from "../../state/notify.js";
import { Button, IconButton } from "../../ui/index.js";
import { taskMessagesCatalog, useTasksT } from "./messages.js";
import { readableMarkdown } from "./readable-markdown.js";

/** Readable Markdown without executable HTML, loaded media or automatic navigation. */
const ALLOWED = ["p", "br", "strong", "em", "code", "pre", "ul", "ol", "li", "blockquote", "a", "img", "hr", "h1", "h2", "h3", "h4", "h5", "h6"] as const;
interface HastNode {
  readonly type: string;
  readonly value?: string;
  readonly properties?: { readonly className?: readonly string[] };
  readonly children?: readonly HastNode[];
}
function textOf(node: HastNode | undefined): string {
  if (node === undefined) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function CopyButton({ value, kind }: { readonly value: string; readonly kind: "link" | "code" }): ReactElement {
  const t = useTasksT();
  const copy = () => {
    void copyText(value).then((ok) => notify(ok
      ? { tone: "success", message: taskMessagesCatalog.t("tasks.list.copied") }
      : { tone: "error", message: taskMessagesCatalog.t("tasks.list.copyFailed") }));
  };
  const label = t(kind === "code" ? "tasks.list.copyCode" : "tasks.list.copyLink");
  return kind === "code"
    ? <Button icon="copy" size="sm" variant="ghost" className="tasks-md-copy" aria-label={label} onPress={copy}>{t("tasks.list.copy")}</Button>
    : <IconButton icon="copy" size="sm" label={label} className="tasks-md-copy" onPress={copy} />;
}

function InertLink({ label, labelText, address }: {
  readonly label: ReactNode; readonly labelText: string; readonly address: string;
}): ReactElement {
  return (
    <span className="tasks-md-link" title={address}>
      <span className="tasks-md-link-label">{label}</span>
      {address.length === 0 || labelText === address ? null : <> (<span className="tasks-md-address">{address}</span>)</>}
      {address.length === 0 ? null : <CopyButton value={address} kind="link" />}
    </span>
  );
}

function CodeBlock({ node, children }: { readonly node: HastNode | undefined; readonly children: ReactNode }): ReactElement {
  const t = useTasksT();
  const [wrapped, setWrapped] = useState(false);
  const code = node?.children?.find(child => child.type === "element");
  const language = code?.properties?.className?.find(value => value.startsWith("language-"))?.slice(9) || "text";
  return (
    <div className="tasks-md-pre" data-wrap={wrapped}>
      <div className="tasks-md-code-head"><span>{language}</span><div className="tasks-md-code-actions">
        <Button size="sm" variant={wrapped ? "secondary" : "ghost"} aria-pressed={wrapped}
          onPress={() => setWrapped(value => !value)}>{t("tasks.list.wrapCode")}</Button>
        <CopyButton value={textOf(node)} kind="code" />
      </div></div>
      <pre tabIndex={0} aria-label={language}>{children}</pre>
    </div>
  );
}

const components: Components = {
  a: ({ href, children, node }) => <InertLink label={children} labelText={textOf(node as HastNode | undefined)} address={typeof href === "string" ? href : ""} />,
  img: ({ alt, src }) => <InertLink label={alt ?? ""} labelText={alt ?? ""} address={typeof src === "string" ? src : ""} />,
  pre: ({ node, children }) => <CodeBlock node={node as HastNode | undefined}>{children}</CodeBlock>,
};

export const AgentMarkdown = memo(function AgentMarkdown({ text }: { readonly text: string }): ReactElement {
  return (
    <Markdown allowedElements={ALLOWED} unwrapDisallowed components={components} remarkPlugins={[readableMarkdown]} urlTransform={(url) => url}>
      {text}
    </Markdown>
  );
});
