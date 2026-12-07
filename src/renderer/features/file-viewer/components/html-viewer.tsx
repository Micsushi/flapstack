import { createElement, useMemo, type ReactNode } from "react"

const maxSourceLength = 120_000
const maxNodes = 2000
const maxDepth = 32
const tags = new Set([
  "article",
  "main",
  "section",
  "header",
  "footer",
  "aside",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "strong",
  "b",
  "em",
  "i",
  "mark",
  "code",
  "pre",
  "small",
  "sup",
  "sub",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
])

const classes: Readonly<Record<string, string>> = {
  h1: "mt-4 mb-2 text-2xl font-semibold",
  h2: "mt-4 mb-2 text-xl font-semibold",
  h3: "mt-3 mb-2 text-lg font-semibold",
  h4: "mt-3 mb-2 text-base font-semibold",
  h5: "mt-3 mb-2 font-semibold",
  h6: "mt-3 mb-2 font-semibold",
  p: "my-2",
  blockquote: "my-2 border-l-2 border-border pl-3",
  pre: "my-2 overflow-auto rounded-md bg-muted p-3",
  ul: "my-2 list-disc pl-5",
  ol: "my-2 list-decimal pl-5",
  table: "my-2 border-collapse text-left",
  caption: "mb-1 text-muted-foreground",
  th: "border border-border bg-muted px-2 py-1",
  td: "border border-border px-2 py-1",
}

function projectHtml(source: string): ReactNode[] | null {
  if (source.length > maxSourceLength) return null
  const template = document.createElement("template")
  // Why: Template contents have no browsing context. Only projected React nodes are mounted.
  template.innerHTML = source
  let remaining = maxNodes
  let tooComplex = false
  function project(node: Node, depth: number, key: number): ReactNode {
    if (tooComplex) return null
    if (--remaining < 0 || depth > maxDepth) {
      tooComplex = true
      return null
    }
    if (node.nodeType === Node.TEXT_NODE) return node.textContent
    if (node.nodeType !== Node.ELEMENT_NODE) return null
    const { localName, namespaceURI } = node as Element
    if (namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(localName)) return null
    const tag = localName === "a" ? "span" : localName
    const children = Array.from(node.childNodes, (child, index) => project(child, depth + 1, index))
    if (tag === "br" || tag === "hr") return createElement(tag, { key })
    const projected = createElement(tag, { key, className: classes[tag] }, children)
    return tag === "table" ? (
      <div key={key} className="overflow-x-auto">
        {projected}
      </div>
    ) : (
      projected
    )
  }
  const result = Array.from(template.content.childNodes, (node, index) => project(node, 1, index))
  return tooComplex ? null : result
}

export function HtmlViewer({ content }: { content: string }) {
  const preview = useMemo(() => projectHtml(content), [content])
  return (
    <section
      className="h-full overflow-auto break-words px-4 py-3 text-sm"
      aria-label="HTML preview"
    >
      <p className="mb-3 text-xs text-muted-foreground">
        {preview === null
          ? "This HTML exceeds preview limits. Open Source to read or edit it."
          : "This preview shows text and structure. Open Source to see the full file."}
      </p>
      {preview}
    </section>
  )
}
