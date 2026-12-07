import { createContext, createElement, useContext, useRef, type RefObject } from "react"
import { Streamdown, defaultRehypePlugins, type Components } from "streamdown"

import { cn } from "@/lib/utils"

const previewLimit = 120_000
const taskMarker = /^(?:[-+*]|\d{1,9}[.)])[\t ]+\[([ xX])\][\t ]*(.*)/
const bom = "\uFEFF"
const previewRehype = [defaultRehypePlugins.sanitize]

const headingLevels = {
  h1: "text-3xl",
  h2: "text-2xl",
  h3: "text-xl",
  h4: "text-lg",
  h5: "text-base",
  h6: "text-sm",
} as const

function frontmatterEnd(content: string) {
  const opening = /^\uFEFF?(---|\+\+\+)[\t ]*(?:\r\n|\r|\n)/.exec(content)
  if (!opening) return 0
  const closing =
    opening[1] === "---"
      ? /(?:^|[\r\n])(?:---|\.\.\.)[\t ]*(?:\r\n|\r|\n|$)/
      : /(?:^|[\r\n])\+\+\+[\t ]*(?:\r\n|\r|\n|$)/
  const rest = content.slice(opening[0].length)
  const match = closing.exec(rest)
  return match ? opening[0].length + match.index + match[0].length : content.length
}

interface MarkdownViewerProps {
  content: string
  editable: boolean
  onChange: (before: string, after: string) => void
}

const MarkdownViewContext = createContext<
  MarkdownViewerProps & {
    frontmatterEnd: number
    focusHeading: RefObject<{ offset: number; content: string } | null>
  }
>({
  content: "",
  frontmatterEnd: 0,
  focusHeading: { current: null },
  editable: false,
  onChange: () => undefined,
})

const TaskItem: NonNullable<Exclude<Components["li"], string | undefined>> = ({
  node,
  className,
  children,
}) => {
  const { content, editable, onChange } = useContext(MarkdownViewContext)
  const offset = node?.position?.start.offset
  const start = offset === undefined ? undefined : offset + Number(content.startsWith(bom))
  const sourceLine =
    start === undefined ? "" : content.slice(start, start + 4096).split(/\r\n|\r|\n/, 1)[0]
  const match = className?.split(" ").includes("task-list-item") && taskMarker.exec(sourceLine)
  if (start === undefined || !match) return <li className={className}>{children}</li>
  const mark = start + match[0].indexOf("[") + 1
  return (
    <li className={className}>
      <input
        className="mr-2 align-middle"
        type="checkbox"
        aria-label={match[2].trim().slice(0, 160) || "Markdown task"}
        checked={match[1] !== " "}
        disabled={!editable}
        onChange={(event) =>
          onChange(
            content,
            content.slice(0, mark) +
              (event.currentTarget.checked ? "x" : " ") +
              content.slice(mark + 1),
          )
        }
      />
      {children}
    </li>
  )
}

const Heading: NonNullable<Exclude<Components["h1"], string | undefined>> = ({
  node,
  children,
  className,
  ...attributes
}) => {
  const { content, editable, onChange, frontmatterEnd, focusHeading } =
    useContext(MarkdownViewContext)
  const tag = (node?.tagName ?? "h1") as keyof typeof headingLevels
  const level = Number(tag.slice(1))
  const offset = node?.position?.start.offset
  const start = offset === undefined ? -1 : offset + Number(content.startsWith(bom))
  const lineStart =
    Math.max(content.lastIndexOf("\n", start - 1), content.lastIndexOf("\r", start - 1)) + 1
  const line = content.slice(lineStart, lineStart + 4096).split(/\r\n|\r|\n/, 1)[0]
  const match = /^(\uFEFF?)(#{1,6})[\t ]+\S/.exec(line)
  const marker = lineStart + (match?.[1].length ?? 0)
  const heading = createElement(
    tag,
    {
      ...attributes,
      className: cn("mt-6 mb-2 font-semibold", headingLevels[tag], className),
      "data-streamdown": `heading-${level}`,
    },
    children,
  )
  if (
    !editable ||
    !match ||
    match[2].length !== level ||
    start !== marker ||
    lineStart < frontmatterEnd ||
    (lineStart > 0 && match[1].startsWith(bom))
  )
    return heading
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
      {heading}
      <select
        aria-label={`Heading level for ${line
          .slice(match[0].length - 1)
          .trim()
          .slice(0, 96)}`}
        className="h-7 rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring/40"
        value={level}
        ref={(select) => {
          const focus = focusHeading.current
          if (select && focus?.offset === marker && focus.content === content) {
            focusHeading.current = null
            select.focus()
          }
        }}
        onChange={(event) => {
          const next = Number(event.currentTarget.value)
          if (!Number.isInteger(next) || next < 1 || next > 6 || next === level) return
          const after = content.slice(0, marker) + "#".repeat(next) + content.slice(marker + level)
          if (event.currentTarget.matches(":focus"))
            focusHeading.current = { offset: marker, content: after }
          onChange(content, after)
        }}
      >
        {Object.keys(headingLevels).map((key) => (
          <option key={key} value={key.slice(1)}>
            Heading {key.slice(1)}
          </option>
        ))}
      </select>
    </div>
  )
}

const components: Components = {
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  a: ({ children }) => <span className="underline">{children}</span>,
  img: ({ alt }) => <span className="text-muted-foreground">[Image{alt ? ` · ${alt}` : ""}]</span>,
  code: ({ children, className }) => <code className={className}>{children}</code>,
  pre: ({ children }) => <pre className="overflow-auto rounded-md bg-muted p-3">{children}</pre>,
  input: () => null,
  li: TaskItem,
}

export function MarkdownViewer(props: MarkdownViewerProps) {
  const focusHeading = useRef<{ offset: number; content: string } | null>(null)
  return (
    <section className="h-full overflow-auto px-4 py-3" aria-label="Rendered Markdown">
      {props.content.length > previewLimit ? (
        <p className="text-sm text-muted-foreground">
          This document is too large to render. Open Source to read or edit it.
        </p>
      ) : (
        <MarkdownViewContext.Provider
          value={{ ...props, frontmatterEnd: frontmatterEnd(props.content), focusHeading }}
        >
          <Streamdown
            mode="static"
            className="space-y-3 break-words text-sm"
            controls={false}
            skipHtml
            normalizeHtmlIndentation={false}
            parseIncompleteMarkdown={false}
            rehypePlugins={previewRehype}
            components={components}
          >
            {props.content}
          </Streamdown>
        </MarkdownViewContext.Provider>
      )}
    </section>
  )
}
