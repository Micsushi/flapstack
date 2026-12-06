import { cn } from "../lib/utils"
import {
  memo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MouseEvent,
} from "react"
import { Streamdown, parseMarkdownIntoBlocks } from "streamdown"
import remarkBreaks from "remark-breaks"
import remarkGfm from "remark-gfm"
import { Copy, Check } from "lucide-react"
import { toast } from "sonner"
import { useCodeTheme } from "../lib/hooks/use-code-theme"
import { highlightCode } from "../lib/themes/shiki-theme-loader"
import { MermaidBlock } from "./mermaid-block"

type MarkdownNode = {
  type: string
  url?: string
  value?: string
  children?: MarkdownNode[]
  data?: { hProperties: { title: string } }
}

function localFileLabels(interactive: boolean) {
  const label = (node: MarkdownNode): string =>
    node.value ?? node.children?.map(label).join("") ?? ""
  function visit(parent: MarkdownNode) {
    if (!parent.children) return
    parent.children = parent.children.flatMap((node) => {
      visit(node)
      if (node.type === "link" && /^(?:file:|\/?[a-z]:[\\/]|\/(?!\/))/i.test(node.url ?? "")) {
        if (interactive && node.url && label(node)) {
          let path = node.url
          if (/^file:/i.test(path)) {
            try {
              const url = new URL(path)
              path = (url.hostname ? `//${url.hostname}` : "") + decodeURIComponent(url.pathname)
            } catch {}
          }
          path = path.replace(/^\/([a-z]:[\\/])/i, "$1")
          return [
            { type: "inlineCode", value: label(node), data: { hProperties: { title: path } } },
          ]
        }
        return node.children ?? []
      }
      return [node]
    })
  }
  return visit
}

const remarkLocalFileLabels = () => localFileLabels(false)
function remarkLocalFileChips() {
  const preservePathChips = localFileLabels(true)
  const cleanProse = (node: MarkdownNode) => {
    if (node.type === "text" && node.value) node.value = stripEmojis(node.value)
    node.children?.forEach(cleanProse)
  }
  return (node: MarkdownNode) => {
    preservePathChips(node)
    cleanProse(node)
  }
}
const chatRemarkPlugins = [remarkGfm, remarkBreaks, remarkLocalFileLabels]
const chipRemarkPlugins = [remarkGfm, remarkBreaks, remarkLocalFileChips]

export function looksLikeFilePath(code: string) {
  const path = code.replace(/^(["'])(.*)\1$/, "$2").replace(/:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/, "")
  if (/\s--?\w|\.[\w]+\s+\S|\s[|<>]/.test(path)) return false
  if (/^(?:[a-z]:|[~.]*)[\\/]/i.test(path)) return !/\s/.test(path) || /\.\w+$/.test(path)
  return /^[\w.@+-]+(?:[\\/][\w.@+-]+)+[\\/]?$|^[\w.@+-]+\.\w+$/.test(path)
}

export function stripEmojis(text: string): string {
  return text
    .replace(/[\u{1F600}-\u{1F64F}]/gu, "")
    .replace(/[\u{1F300}-\u{1F5FF}]/gu, "")
    .replace(/[\u{1F680}-\u{1F6FF}]/gu, "")
    .replace(/[\u{1F1E0}-\u{1F1FF}]/gu, "")
    .replace(/[\u{1F900}-\u{1F9FF}]/gu, "")
    .replace(/[\u{1FA00}-\u{1FAFF}]/gu, "")
    .replace(/[\u{2700}-\u{27BF}]/gu, "")
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

const codeBlockTextSize = {
  sm: "text-sm",
  md: "text-sm",
  lg: "text-sm",
}

function openMarkdownLink(event: MouseEvent<HTMLAnchorElement>, href: string | undefined) {
  event.preventDefault()
  if (!href) return
  const reportFailure = () => toast.error("Could not open link")
  if (!window.desktopApi?.openExternal) {
    reportFailure()
    return
  }
  void window.desktopApi.openExternal(href).catch(reportFailure)
}

function CodeBlock({
  language,
  children,
  themeId,
  size = "md",
}: {
  language?: string
  children: string
  themeId: string
  size?: "sm" | "md" | "lg"
}) {
  const [copiedCode, setCopiedCode] = useState<{ text: string } | null>(null)
  const copyRequest = useRef(0)
  const copied = copiedCode?.text === children
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null)

  const handleCopy = useCallback(() => {
    const clipboard = navigator.clipboard
    if (!clipboard) {
      toast.error("Could not copy code")
      return
    }
    const request = ++copyRequest.current
    void clipboard
      .writeText(children)
      .then(() => {
        if (copyRequest.current === request) setCopiedCode({ text: children })
      })
      .catch(() => {
        if (copyRequest.current === request) toast.error("Could not copy code")
      })
  }, [children])

  useLayoutEffect(() => {
    return () => {
      copyRequest.current++
    }
  }, [children])

  useEffect(() => {
    if (copiedCode === null) return
    const clear = setTimeout(() => setCopiedCode(null), 2000)
    return () => clearTimeout(clear)
  }, [copiedCode])

  const shouldHighlight = language && language !== "plaintext" && language !== "text"

  useEffect(() => {
    if (!shouldHighlight) return

    let cancelled = false

    void highlightCode(children, language, themeId)
      .then((html) => {
        if (!cancelled) {
          setHighlightedHtml(html)
        }
      })
      .catch((error) => {
        if (!cancelled) console.error("Failed to highlight code:", error)
      })

    return () => {
      cancelled = true
    }
  }, [children, language, themeId, shouldHighlight])

  const htmlContent = shouldHighlight
    ? (highlightedHtml ?? escapeHtml(children))
    : escapeHtml(children)

  return (
    <div className="relative mt-2 mb-4 rounded-[10px] bg-muted/50 overflow-hidden">
      <button
        onClick={handleCopy}
        tabIndex={-1}
        className="absolute top-[6px] right-[6px] p-1 z-2"
        title={copied ? "Copied!" : "Copy code"}
      >
        <div className="relative w-3.5 h-3.5">
          <Copy
            className={cn(
              "absolute inset-0 w-3 h-3 text-muted-foreground transition-[opacity,transform] duration-200 ease-out hover:text-foreground",
              copied ? "opacity-0 scale-50" : "opacity-100 scale-100",
            )}
          />
          <Check
            className={cn(
              "absolute inset-0 w-3 h-3 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
              copied ? "opacity-100 scale-100" : "opacity-0 scale-50",
            )}
          />
        </div>
      </button>
      <pre
        className={cn(
          "m-0 bg-transparent",
          "text-foreground",
          codeBlockTextSize[size],
          "px-4 py-3",
          "overflow-x-auto",
          "whitespace-pre",
          "[&_*]:whitespace-pre [&_*]:bg-transparent",
          "[&_pre]:m-0 [&_code]:m-0",
          "[&_pre]:p-0 [&_code]:p-0",
        )}
        style={{
          fontFamily:
            "SFMono-Regular, Menlo, Consolas, 'PT Mono', 'Liberation Mono', Courier, monospace",
          lineHeight: 1.5,
          tabSize: 2,
        }}
      >
        <code dangerouslySetInnerHTML={{ __html: htmlContent }} />
      </pre>
    </div>
  )
}

type MarkdownSize = "sm" | "md" | "lg"

interface ChatMarkdownRendererProps {
  content: string
  size?: MarkdownSize
  className?: string
  syntaxHighlight?: boolean
  isStreaming?: boolean
  wrapInlineCode?: boolean
}

const sizeStyles: Record<
  MarkdownSize,
  {
    h1: string
    h2: string
    h3: string
    h4: string
    h5: string
    h6: string
    p: string
    ul: string
    ol: string
    li: string
    inlineCode: string
    blockquote: string
    hr: string
    table: string
    thead: string
    tbody: string
    tr: string
    th: string
    td: string
  }
> = {
  sm: {
    h1: "text-base font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h2: "text-base font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h3: "text-sm font-semibold text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h4: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h5: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h6: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    p: "text-sm text-foreground/80 my-px leading-normal py-[3px]",
    ul: "list-disc list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    ol: "list-decimal list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    li: "text-sm text-foreground/80 py-[3px]",
    inlineCode:
      "bg-foreground/[0.06] dark:bg-foreground/[0.1] font-mono text-[85%] rounded px-[0.4em] py-[0.2em] break-normal",
    blockquote: "border-l-2 border-foreground/20 pl-3 text-foreground/70 mb-px text-sm",
    hr: "mt-8 mb-4 border-t border-border",
    table: "w-full text-sm",
    thead: "border-b border-border",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-border",
    th: "text-left text-sm font-medium text-foreground px-3 py-2 bg-muted/50 border-r border-border last:border-r-0",
    td: "text-sm text-foreground/80 px-3 py-2 border-r border-border last:border-r-0",
  },
  md: {
    h1: "text-[1.5em] font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h2: "text-[1.5em] font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h3: "text-[1.25em] font-semibold text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h4: "text-base font-semibold text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h5: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h6: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    p: "text-sm text-foreground/80 my-px leading-normal py-[3px]",
    ul: "list-disc list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    ol: "list-decimal list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    li: "text-sm text-foreground/80 py-[3px]",
    inlineCode:
      "bg-foreground/[0.06] dark:bg-foreground/[0.1] font-mono text-[85%] rounded px-[0.4em] py-[0.2em] break-normal",
    blockquote: "border-l-2 border-foreground/20 pl-4 text-foreground/70 mb-px",
    hr: "mt-8 mb-4 border-t border-border",
    table: "w-full text-sm",
    thead: "border-b border-border",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-border",
    th: "text-left text-sm font-medium text-foreground px-3 py-2 bg-muted/50 border-r border-border last:border-r-0",
    td: "text-sm text-foreground/80 px-3 py-2 border-r border-border last:border-r-0",
  },
  lg: {
    h1: "text-[1.875em] font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h2: "text-[1.5em] font-semibold text-foreground mt-[1.4em] mb-px first:mt-0 leading-[1.3]",
    h3: "text-[1.25em] font-semibold text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h4: "text-base font-semibold text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h5: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    h6: "text-sm font-medium text-foreground mt-[1em] mb-px first:mt-0 leading-[1.3]",
    p: "text-sm text-foreground/80 my-px leading-normal py-[3px]",
    ul: "list-disc list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    ol: "list-decimal list-inside text-sm text-foreground/80 mb-px marker:text-foreground/60",
    li: "text-sm text-foreground/80 py-[3px]",
    inlineCode:
      "bg-foreground/[0.06] dark:bg-foreground/[0.1] font-mono text-[85%] rounded px-[0.4em] py-[0.2em] break-normal",
    blockquote: "border-l-2 border-foreground/20 pl-4 text-foreground/70 mb-px",
    hr: "mt-8 mb-4 border-t border-border",
    table: "w-full text-sm",
    thead: "border-b border-border",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-border",
    th: "text-left text-sm font-medium text-foreground px-3 py-2 bg-muted/50 border-r border-border last:border-r-0",
    td: "text-sm text-foreground/80 px-3 py-2 border-r border-border last:border-r-0",
  },
}

function createCodeComponent(
  codeTheme: string,
  size: MarkdownSize,
  styles: typeof sizeStyles.md,
  isStreaming: boolean = false,
  inlineChips = false,
  wrapInlineCode = false,
) {
  return function CodeComponent({ className, children, node, ...props }: any) {
    const match = /language-(\w+)/.exec(className || "")
    const language = match ? match[1] : undefined
    const codeContent = String(children)

    const isCodeBlock = language || (codeContent.includes("\n") && codeContent.length > 100)

    if (isCodeBlock) {
      if (language === "mermaid") {
        return (
          <MermaidBlock
            code={codeContent.replace(/\n$/, "")}
            size={size}
            isStreaming={isStreaming}
          />
        )
      }

      return (
        <CodeBlock language={language} themeId={codeTheme} size={size}>
          {codeContent.replace(/\n$/, "")}
        </CodeBlock>
      )
    }

    const showsPath = looksLikeFilePath(codeContent)
    const codeWrap = showsPath || wrapInlineCode ? "[overflow-wrap:anywhere]" : "whitespace-nowrap"
    if (!inlineChips) return <span className={cn(styles.inlineCode, codeWrap)}>{children}</span>
    const path = typeof props.title === "string" ? props.title : undefined
    return (
      <span
        className={cn(
          styles.inlineCode,
          codeWrap,
          "cursor-pointer select-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
        )}
        title={path}
        role="button"
        tabIndex={0}
        data-chat-chip={path ?? codeContent}
        data-chat-path={showsPath ? "path" : path ? "location" : undefined}
      >
        {children}
      </span>
    )
  }
}

export const ChatMarkdownRenderer = memo(function ChatMarkdownRenderer({
  content,
  size = "md",
  className,
  isStreaming = false,
  wrapInlineCode = false,
}: ChatMarkdownRendererProps) {
  const codeTheme = useCodeTheme()
  const styles = sizeStyles[size]

  const processedContent = useMemo(() => stripEmojis(content), [content])

  const components = useMemo(
    () => ({
      h1: ({ children, ...props }: any) => (
        <h1 className={styles.h1} {...props}>
          {children}
        </h1>
      ),
      h2: ({ children, ...props }: any) => (
        <h2 className={styles.h2} {...props}>
          {children}
        </h2>
      ),
      h3: ({ children, ...props }: any) => (
        <h3 className={styles.h3} {...props}>
          {children}
        </h3>
      ),
      h4: ({ children, ...props }: any) => (
        <h4 className={styles.h4} {...props}>
          {children}
        </h4>
      ),
      h5: ({ children, ...props }: any) => (
        <h5 className={styles.h5} {...props}>
          {children}
        </h5>
      ),
      h6: ({ children, ...props }: any) => (
        <h6 className={styles.h6} {...props}>
          {children}
        </h6>
      ),
      p: ({ children, ...props }: any) => (
        <p className={styles.p} {...props}>
          {children}
        </p>
      ),
      ul: ({ children, ...props }: any) => (
        <ul className={styles.ul} {...props}>
          {children}
        </ul>
      ),
      ol: ({ children, ...props }: any) => (
        <ol className={styles.ol} {...props}>
          {children}
        </ol>
      ),
      li: ({ children, ...props }: any) => (
        <li className={styles.li} {...props}>
          {children}
        </li>
      ),
      a: ({ href, children, ...props }: any) => (
        <a
          href={href}
          onClick={(event) => openMarkdownLink(event, href)}
          className="text-blue-600 dark:text-blue-400 no-underline hover:underline hover:decoration-current underline-offset-2 decoration-1 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/30 focus-visible:rounded-sm"
          {...props}
        >
          {children}
        </a>
      ),
      strong: ({ children, ...props }: any) => (
        <strong className="font-medium text-foreground" {...props}>
          {children}
        </strong>
      ),
      em: ({ children, ...props }: any) => (
        <em className="italic" {...props}>
          {children}
        </em>
      ),
      blockquote: ({ children, ...props }: any) => (
        <blockquote className={styles.blockquote} {...props}>
          {children}
        </blockquote>
      ),
      hr: ({ ...props }: any) => <hr className={styles.hr} {...props} />,
      table: ({ children, ...props }: any) => (
        <div className="overflow-x-auto my-3 rounded-lg border border-border overflow-hidden">
          <table className={cn(styles.table, "border-collapse")} {...props}>
            {children}
          </table>
        </div>
      ),
      thead: ({ children, ...props }: any) => (
        <thead className={styles.thead} {...props}>
          {children}
        </thead>
      ),
      tbody: ({ children, ...props }: any) => (
        <tbody className={styles.tbody} {...props}>
          {children}
        </tbody>
      ),
      tr: ({ children, ...props }: any) => (
        <tr className={styles.tr} {...props}>
          {children}
        </tr>
      ),
      th: ({ children, ...props }: any) => (
        <th className={styles.th} {...props}>
          {children}
        </th>
      ),
      td: ({ children, ...props }: any) => (
        <td className={styles.td} {...props}>
          {children}
        </td>
      ),
      pre: ({ children }: any) => <>{children}</>,
      code: createCodeComponent(codeTheme, size, styles, isStreaming, false, wrapInlineCode),
    }),
    [styles, codeTheme, size, isStreaming, wrapInlineCode],
  )

  return (
    <div
      className={cn(
        "prose prose-sm max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none",
        "prose-p:my-0 prose-ul:my-0 prose-ol:my-0 prose-li:my-0",
        "prose-ul:pl-0 prose-ol:pl-0 prose-li:pl-0",
        "prose-hr:my-0",
        "prose-table:my-0",
        "[&_li>p]:inline [&_li>p]:mb-0",
        "overflow-hidden break-words",
        "[&_p:has(+hr)]:mb-6 [&_ul:has(+hr)]:mb-6 [&_ol:has(+hr)]:mb-6 [&_div:has(+hr)]:mb-6 [&_table:has(+hr)]:mb-6 [&_h1:has(+hr)]:mb-6 [&_h2:has(+hr)]:mb-6 [&_h3:has(+hr)]:mb-6 [&_blockquote:has(+hr)]:mb-6",
        "[&_hr+p]:mt-4 [&_hr+ul]:mt-4 [&_hr+ol]:mt-4",
        "[&_div+p]:mt-2 [&_div+ul]:mt-2 [&_div+ol]:mt-2",
        "[&_table+p]:mt-4 [&_table+ul]:mt-4 [&_table+ol]:mt-4",
        className,
      )}
    >
      <Streamdown
        mode="streaming"
        components={components}
        remarkPlugins={chatRemarkPlugins}
        isAnimating={isStreaming}
        parseIncompleteMarkdown={isStreaming}
        controls={false}
      >
        {processedContent}
      </Streamdown>
    </div>
  )
})

export const CompactMarkdownRenderer = memo(function CompactMarkdownRenderer({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  return <ChatMarkdownRenderer content={content} size="sm" className={className} />
})

export const FullscreenMarkdownRenderer = memo(function FullscreenMarkdownRenderer({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  return <ChatMarkdownRenderer content={content} size="lg" className={className} />
})

function hashString(str: string): string {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i)
  }
  return (hash >>> 0).toString(36)
}

interface ParsedBlock {
  content: string
  key: string
}

function parseIntoBlocks(markdown: string): ParsedBlock[] {
  try {
    const blocks = parseMarkdownIntoBlocks(markdown)
    const seen = new Map<string, number>()
    return blocks.map((content) => {
      const baseKey = hashString(content)
      const occurrence = seen.get(baseKey) ?? 0
      seen.set(baseKey, occurrence + 1)
      const key = occurrence > 0 ? `${baseKey}-${occurrence}` : baseKey
      return { content, key }
    })
  } catch {
    return [{ content: markdown, key: `fallback-${hashString(markdown)}` }]
  }
}

const MemoizedMarkdownBlock = memo(
  function MemoizedMarkdownBlock({
    content,
    size,
    className,
    codeTheme,
  }: {
    content: string
    size: MarkdownSize
    className?: string
    codeTheme: string
  }) {
    const styles = sizeStyles[size]

    const components = useMemo(
      () => ({
        h1: ({ children, ...props }: any) => (
          <h1 className={styles.h1} {...props}>
            {children}
          </h1>
        ),
        h2: ({ children, ...props }: any) => (
          <h2 className={styles.h2} {...props}>
            {children}
          </h2>
        ),
        h3: ({ children, ...props }: any) => (
          <h3 className={styles.h3} {...props}>
            {children}
          </h3>
        ),
        h4: ({ children, ...props }: any) => (
          <h4 className={styles.h4} {...props}>
            {children}
          </h4>
        ),
        h5: ({ children, ...props }: any) => (
          <h5 className={styles.h5} {...props}>
            {children}
          </h5>
        ),
        h6: ({ children, ...props }: any) => (
          <h6 className={styles.h6} {...props}>
            {children}
          </h6>
        ),
        p: ({ children, ...props }: any) => (
          <p className={styles.p} {...props}>
            {children}
          </p>
        ),
        ul: ({ children, ...props }: any) => (
          <ul className={styles.ul} {...props}>
            {children}
          </ul>
        ),
        ol: ({ children, ...props }: any) => (
          <ol className={styles.ol} {...props}>
            {children}
          </ol>
        ),
        li: ({ children, ...props }: any) => (
          <li className={styles.li} {...props}>
            {children}
          </li>
        ),
        a: ({ href, children, ...props }: any) => (
          <a
            href={href}
            onClick={(event) => openMarkdownLink(event, href)}
            className="text-blue-600 dark:text-blue-400 no-underline hover:underline hover:decoration-current underline-offset-2 decoration-1 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/30 focus-visible:rounded-sm"
            {...props}
          >
            {children}
          </a>
        ),
        strong: ({ children, ...props }: any) => (
          <strong className="font-medium text-foreground" {...props}>
            {children}
          </strong>
        ),
        em: ({ children, ...props }: any) => (
          <em className="italic" {...props}>
            {children}
          </em>
        ),
        blockquote: ({ children, ...props }: any) => (
          <blockquote className={styles.blockquote} {...props}>
            {children}
          </blockquote>
        ),
        hr: ({ ...props }: any) => <hr className={styles.hr} {...props} />,
        table: ({ children, ...props }: any) => (
          <div className="overflow-x-auto my-3 rounded-lg border border-border overflow-hidden">
            <table className={cn(styles.table, "border-collapse")} {...props}>
              {children}
            </table>
          </div>
        ),
        thead: ({ children, ...props }: any) => (
          <thead className={styles.thead} {...props}>
            {children}
          </thead>
        ),
        tbody: ({ children, ...props }: any) => (
          <tbody className={styles.tbody} {...props}>
            {children}
          </tbody>
        ),
        tr: ({ children, ...props }: any) => (
          <tr className={styles.tr} {...props}>
            {children}
          </tr>
        ),
        th: ({ children, ...props }: any) => (
          <th className={styles.th} {...props}>
            {children}
          </th>
        ),
        td: ({ children, ...props }: any) => (
          <td className={styles.td} {...props}>
            {children}
          </td>
        ),
        pre: ({ children }: any) => <>{children}</>,
        code: createCodeComponent(codeTheme, size, styles, false, true),
      }),
      [styles, codeTheme, size],
    )

    if (!content.trim()) return null

    return (
      <Streamdown
        mode="static"
        components={components}
        remarkPlugins={chipRemarkPlugins}
        controls={false}
      >
        {content}
      </Streamdown>
    )
  },
  (prevProps, nextProps) => {
    return (
      prevProps.content === nextProps.content &&
      prevProps.size === nextProps.size &&
      prevProps.className === nextProps.className &&
      prevProps.codeTheme === nextProps.codeTheme
    )
  },
)

MemoizedMarkdownBlock.displayName = "MemoizedMarkdownBlock"

export const MemoizedMarkdown = memo(function MemoizedMarkdown({
  content,
  id,
  size = "sm",
  className,
}: {
  content: string
  id: string
  size?: MarkdownSize
  className?: string
}) {
  const codeTheme = useCodeTheme()

  const blocks = useMemo(() => parseIntoBlocks(content), [content])

  return (
    <div
      className={cn(
        "prose prose-sm max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none",
        "prose-p:my-0 prose-ul:my-0 prose-ol:my-0 prose-li:my-0",
        "prose-ul:pl-0 prose-ol:pl-0 prose-li:pl-0",
        "prose-hr:my-0",
        "prose-table:my-0",
        "[&_li>p]:inline [&_li>p]:mb-0",
        "overflow-hidden break-words",
        "[&_p:has(+hr)]:mb-6 [&_ul:has(+hr)]:mb-6 [&_ol:has(+hr)]:mb-6 [&_div:has(+hr)]:mb-6 [&_table:has(+hr)]:mb-6 [&_h1:has(+hr)]:mb-6 [&_h2:has(+hr)]:mb-6 [&_h3:has(+hr)]:mb-6 [&_blockquote:has(+hr)]:mb-6",
        "[&_hr+p]:mt-4 [&_hr+ul]:mt-4 [&_hr+ol]:mt-4",
        "[&_div+p]:mt-2 [&_div+ul]:mt-2 [&_div+ol]:mt-2",
        "[&_table+p]:mt-4 [&_table+ul]:mt-4 [&_table+ol]:mt-4",
        className,
      )}
    >
      {blocks.map((block) => (
        <MemoizedMarkdownBlock
          key={`${id}-${block.key}`}
          content={block.content}
          size={size}
          className={className}
          codeTheme={codeTheme}
        />
      ))}
    </div>
  )
})

MemoizedMarkdown.displayName = "MemoizedMarkdown"
