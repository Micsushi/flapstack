import { createContext, useContext } from "react"
import { Streamdown, defaultRehypePlugins, type Components } from "streamdown"

const previewLimit = 120_000
const taskMarker = /^(?:[-+*]|\d{1,9}[.)])[\t ]+\[([ xX])\][\t ]*(.*)/
const previewRehype = [defaultRehypePlugins.sanitize]

interface MarkdownViewerProps {
  content: string
  editable: boolean
  onChange: (before: string, after: string) => void
}

const MarkdownViewContext = createContext<MarkdownViewerProps>({
  content: "",
  editable: false,
  onChange: () => undefined,
})

const TaskItem: NonNullable<Exclude<Components["li"], string | undefined>> = ({
  node,
  className,
  children,
}) => {
  const { content, editable, onChange } = useContext(MarkdownViewContext)
  const start = node?.position?.start.offset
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

const components: Components = {
  a: ({ children }) => <span className="underline">{children}</span>,
  img: ({ alt }) => <span className="text-muted-foreground">[Image{alt ? ` · ${alt}` : ""}]</span>,
  code: ({ children, className }) => <code className={className}>{children}</code>,
  pre: ({ children }) => <pre className="overflow-auto rounded-md bg-muted p-3">{children}</pre>,
  input: () => null,
  li: TaskItem,
}

export function MarkdownViewer(props: MarkdownViewerProps) {
  return (
    <section className="h-full overflow-auto px-4 py-3" aria-label="Rendered Markdown">
      {props.content.length > previewLimit ? (
        <p className="text-sm text-muted-foreground">
          This document is too large to render. Open Source to read or edit it.
        </p>
      ) : (
        <MarkdownViewContext.Provider value={props}>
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
