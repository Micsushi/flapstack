import { memo, useState, useEffect, useLayoutEffect, useRef, useCallback } from "react"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import {
  Copy,
  Check,
  Download,
  AlertTriangle,
  RotateCcw,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw as ResetZoom,
} from "lucide-react"
import { TransformWrapper, TransformComponent, useControls } from "react-zoom-pan-pinch"
import { cn } from "../lib/utils"
import { Dialog, DialogContent, DialogPortal, DialogTitle } from "./ui/dialog"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import * as VisuallyHidden from "@radix-ui/react-visually-hidden"

let mermaidPromise: Promise<typeof import("mermaid")> | null = null
const getMermaid = () => {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid")
  }
  return mermaidPromise
}

const cleanupMermaidErrors = () => {
  const errorSvgs = document.querySelectorAll('svg[id^="mermaid-"]')
  errorSvgs.forEach((svg) => {
    if (svg.parentElement === document.body) {
      svg.remove()
    }
  })
  const containers = document.querySelectorAll('div[id^="dmermaid-"], div[id^="d"]')
  containers.forEach((div) => {
    if (div.parentElement === document.body && div.querySelector("svg")) {
      div.remove()
    }
  })
}

interface MermaidBlockProps {
  code: string
  size?: "sm" | "md" | "lg"
  isStreaming?: boolean
}

type RenderState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; svg: string }
  | { status: "error"; message: string }
  | { status: "parsing" }

const getMermaidConfig = (isDark: boolean): Record<string, unknown> => ({
  startOnLoad: false,
  theme: isDark ? "dark" : "default",
  themeVariables: isDark
    ? {
        primaryColor: "#3b82f6",
        primaryTextColor: "#f4f4f5",
        primaryBorderColor: "#52525b",
        lineColor: "#71717a",
        secondaryColor: "#27272a",
        tertiaryColor: "#18181b",
        background: "#18181b",
        mainBkg: "#27272a",
        nodeBorder: "#52525b",
        clusterBkg: "#27272a",
        defaultLinkColor: "#71717a",
        titleColor: "#f4f4f5",
        edgeLabelBackground: "#27272a",
        actorTextColor: "#f4f4f5",
        actorBorder: "#52525b",
        actorBkg: "#27272a",
        signalColor: "#f4f4f5",
        signalTextColor: "#18181b",
        labelBoxBkgColor: "#27272a",
        labelBoxBorderColor: "#52525b",
        labelTextColor: "#f4f4f5",
        loopTextColor: "#f4f4f5",
        noteBorderColor: "#52525b",
        noteBkgColor: "#27272a",
        noteTextColor: "#f4f4f5",
        sectionBkgColor: "#27272a",
        altSectionBkgColor: "#18181b",
        sectionBkgColor2: "#27272a",
        taskBorderColor: "#52525b",
        taskBkgColor: "#3b82f6",
        taskTextColor: "#f4f4f5",
        taskTextLightColor: "#f4f4f5",
        taskTextOutsideColor: "#f4f4f5",
        activeTaskBorderColor: "#3b82f6",
        gridColor: "#52525b",
        doneTaskBkgColor: "#27272a",
        doneTaskBorderColor: "#52525b",
        critBkgColor: "#dc2626",
        critBorderColor: "#ef4444",
        todayLineColor: "#3b82f6",
        sequenceNumberColor: "#f4f4f5",
        classText: "#f4f4f5",
        labelColor: "#f4f4f5",
        attributeBackgroundColorOdd: "#27272a",
        attributeBackgroundColorEven: "#18181b",
      }
    : {
        primaryColor: "#3b82f6",
        primaryTextColor: "#18181b",
        primaryBorderColor: "#d4d4d8",
        lineColor: "#71717a",
        secondaryColor: "#f4f4f5",
        tertiaryColor: "#fafafa",
        background: "#ffffff",
        mainBkg: "#fafafa",
        nodeBorder: "#d4d4d8",
        clusterBkg: "#f4f4f5",
        defaultLinkColor: "#71717a",
        titleColor: "#18181b",
        edgeLabelBackground: "#fafafa",
      },
  securityLevel: "strict" as const,
  fontFamily: "inherit",
})

function ZoomControls() {
  const { zoomIn, zoomOut, resetTransform } = useControls()

  return (
    <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-black/50 rounded-full px-4 py-2 z-10">
      <button
        onClick={() => zoomOut()}
        className="p-1.5 rounded-full hover:bg-white/10 transition-colors text-white"
        type="button"
        aria-label="Zoom out (-)"
      >
        <ZoomOut className="size-5" />
      </button>
      <button
        onClick={() => zoomIn()}
        className="p-1.5 rounded-full hover:bg-white/10 transition-colors text-white"
        type="button"
        aria-label="Zoom in (+)"
      >
        <ZoomIn className="size-5" />
      </button>
      <div className="w-px h-5 bg-white/20 mx-1" />
      <button
        onClick={() => resetTransform()}
        className="p-1.5 rounded-full hover:bg-white/10 transition-colors text-white"
        type="button"
        aria-label="Reset zoom (0)"
      >
        <ResetZoom className="size-5" />
      </button>
    </div>
  )
}

const RENDER_DEBOUNCE_MS = 600

const mermaidCache = new Map<string, string>()

const finishedStreamingBlocks = new Set<string>()

const StreamingPlaceholder = memo(function StreamingPlaceholder() {
  return (
    <div className="relative mt-2 mb-4 rounded-[10px] bg-muted/50 overflow-hidden">
      <div className="p-4 min-h-[60px] flex items-center justify-center">
        <span className="text-muted-foreground text-sm">Creating diagram...</span>
      </div>
    </div>
  )
})

const MermaidBlockInner = memo(function MermaidBlockInner({ code }: { code: string }) {
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
  const [renderState, setRenderState] = useState<RenderState>(() => {
    const cacheKey = `${code}-${isDark ? "dark" : "light"}`
    const cached = mermaidCache.get(cacheKey)
    if (cached) {
      return { status: "success", svg: cached }
    }
    return { status: "idle" }
  })
  const [copiedCode, setCopiedCode] = useState<{ text: string } | null>(null)
  const copyRequest = useRef(0)
  const copied = copiedCode?.text === code
  const [isFullscreen, setIsFullscreen] = useState(false)
  const renderIdRef = useRef(0)
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const lastRenderedCodeRef = useRef<string>("")
  const lastRenderedThemeRef = useRef<boolean | null>(null)

  const doRender = useCallback(
    async (currentRenderId: number) => {
      setRenderState({ status: "loading" })

      try {
        const mermaidModule = await getMermaid()
        const mermaid = mermaidModule.default

        if (currentRenderId !== renderIdRef.current) return

        mermaid.initialize(getMermaidConfig(isDark))

        const id = `mermaid-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

        const { svg } = await mermaid.render(id, code)

        if (currentRenderId !== renderIdRef.current) return

        const cacheKey = `${code}-${isDark ? "dark" : "light"}`
        mermaidCache.set(cacheKey, svg)

        setRenderState({ status: "success", svg })
        lastRenderedCodeRef.current = code
        lastRenderedThemeRef.current = isDark

        cleanupMermaidErrors()
      } catch (error) {
        if (currentRenderId !== renderIdRef.current) return

        const message = error instanceof Error ? error.message : "Failed to render diagram"

        cleanupMermaidErrors()

        const isParseError =
          message.toLowerCase().includes("parse error") ||
          message.toLowerCase().includes("syntax error") ||
          message.toLowerCase().includes("expecting") ||
          message.toLowerCase().includes("unexpected") ||
          message.toLowerCase().includes("no diagram type detected") ||
          message.toLowerCase().includes("lexical error")

        if (isParseError && !lastRenderedCodeRef.current) {
          setRenderState({ status: "parsing" })
        } else {
          setRenderState({ status: "error", message })
        }
      }
    },
    [code, isDark],
  )

  const renderDiagram = useCallback(() => {
    if (code.trim().length < 10) {
      setRenderState({ status: "idle" })
      return
    }

    const hasUnclosedBrackets = (str: string) => {
      const opens = (str.match(/\[/g) || []).length
      const closes = (str.match(/\]/g) || []).length
      return opens > closes
    }
    const hasUnclosedBraces = (str: string) => {
      const opens = (str.match(/\{/g) || []).length
      const closes = (str.match(/\}/g) || []).length
      return opens > closes
    }
    const hasUnclosedParens = (str: string) => {
      const opens = (str.match(/\(/g) || []).length
      const closes = (str.match(/\)/g) || []).length
      return opens > closes
    }
    const hasUnclosedQuotes = (str: string) => {
      const quotes = (str.match(/"/g) || []).length
      return quotes % 2 !== 0
    }

    const looksIncomplete =
      hasUnclosedBrackets(code) ||
      hasUnclosedBraces(code) ||
      hasUnclosedParens(code) ||
      hasUnclosedQuotes(code)

    if (looksIncomplete) {
      setRenderState({ status: "parsing" })
      return
    }

    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current)
    }

    setRenderState({ status: "parsing" })

    debounceTimeoutRef.current = setTimeout(() => {
      const currentRenderId = ++renderIdRef.current
      doRender(currentRenderId).catch(() => {
        setRenderState((state) => {
          if (currentRenderId !== renderIdRef.current || state.status !== "loading") return state
          return { status: "error", message: "Failed to render diagram" }
        })
      })
    }, RENDER_DEBOUNCE_MS)
  }, [code, doRender])

  useEffect(() => {
    const cacheKey = `${code}-${isDark ? "dark" : "light"}`
    const cached = mermaidCache.get(cacheKey)
    if (cached) {
      setRenderState({ status: "success", svg: cached })
      lastRenderedCodeRef.current = code
      lastRenderedThemeRef.current = isDark
      return
    }

    if (code === lastRenderedCodeRef.current && isDark === lastRenderedThemeRef.current) {
      return
    }
    renderDiagram()
  }, [code, isDark, renderDiagram])

  useEffect(() => {
    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current)
      }
      cleanupMermaidErrors()
    }
  }, [])

  useLayoutEffect(() => {
    return () => {
      copyRequest.current += 1
    }
  }, [code])

  useEffect(() => {
    if (copiedCode === null) return
    const timeout = setTimeout(() => setCopiedCode(null), 2000)
    return () => clearTimeout(timeout)
  }, [copiedCode])

  const handleCopy = useCallback(() => {
    const request = ++copyRequest.current
    const reportFailure = () => {
      if (request === copyRequest.current) toast.error("Could not copy diagram code")
    }
    try {
      const clipboard = navigator.clipboard
      if (!clipboard) {
        reportFailure()
        return
      }
      clipboard
        .writeText(code)
        .then(() => {
          if (request === copyRequest.current) setCopiedCode({ text: code })
        })
        .catch(reportFailure)
    } catch {
      reportFailure()
    }
  }, [code])

  const handleDownload = useCallback(() => {
    if (renderState.status !== "success") return

    try {
      const blob = new Blob([renderState.svg], { type: "image/svg+xml" })
      const url = URL.createObjectURL(blob)
      try {
        const a = document.createElement("a")
        a.href = url
        a.download = "diagram.svg"
        a.click()
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch {
      toast.error("Could not download the SVG")
    }
  }, [renderState])

  const openFullscreen = useCallback(() => {
    setIsFullscreen(true)
  }, [])

  const closeFullscreen = useCallback(() => {
    setIsFullscreen(false)
  }, [])

  return (
    <>
      <div className="relative mt-2 mb-4 rounded-[10px] bg-muted/50 overflow-hidden">
        <div className="absolute top-[6px] right-[6px] flex gap-1 z-[2]">
          <button
            onClick={handleCopy}
            tabIndex={-1}
            className="p-1"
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
          {renderState.status === "success" && (
            <>
              <button onClick={handleDownload} tabIndex={-1} className="p-1" title="Download SVG">
                <Download className="w-3 h-3 text-muted-foreground hover:text-foreground transition-colors" />
              </button>
              <button
                onClick={openFullscreen}
                tabIndex={-1}
                className="p-1"
                title="View fullscreen"
              >
                <Maximize2 className="w-3 h-3 text-muted-foreground hover:text-foreground transition-colors" />
              </button>
            </>
          )}
        </div>

        <div className="p-4 min-h-[60px] flex items-center justify-center">
          {renderState.status === "idle" && (
            <div className="text-muted-foreground text-sm">Waiting for diagram...</div>
          )}

          {(renderState.status === "loading" || renderState.status === "parsing") && (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              <span>Creating diagram...</span>
            </div>
          )}

          {renderState.status === "success" && (
            <div
              className={cn(
                "mermaid-diagram w-full overflow-x-auto cursor-pointer",
                "[&_svg]:max-w-full [&_svg]:h-auto [&_svg]:mx-auto",
              )}
              onClick={openFullscreen}
              dangerouslySetInnerHTML={{ __html: renderState.svg }}
            />
          )}

          {renderState.status === "error" && (
            <div className="w-full">
              <div className="flex items-start gap-2 text-destructive text-sm mb-3">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="break-words">{renderState.message}</span>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={renderDiagram}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-muted hover:bg-accent transition-colors"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </button>
              </div>
              <details className="mt-3">
                <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                  Show diagram code
                </summary>
                <pre className="mt-2 p-2 rounded bg-muted text-xs overflow-x-auto whitespace-pre-wrap break-words font-mono">
                  {code}
                </pre>
              </details>
            </div>
          )}
        </div>
      </div>

      <Dialog open={isFullscreen} onOpenChange={setIsFullscreen}>
        <DialogPortal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/90 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
          <DialogPrimitive.Content
            className="fixed inset-0 z-50 flex items-center justify-center outline-none overflow-hidden"
            onPointerDownOutside={(e) => e.preventDefault()}
          >
            <VisuallyHidden.Root>
              <DialogTitle>Mermaid Diagram Viewer</DialogTitle>
            </VisuallyHidden.Root>

            <button
              onClick={closeFullscreen}
              className="absolute top-4 right-4 p-2 rounded-full bg-black/50 hover:bg-black/70 transition-colors text-white z-20"
              type="button"
              aria-label="Close fullscreen (Esc)"
            >
              <X className="size-6" />
            </button>

            {renderState.status === "success" && (
              <div className="w-full h-full overflow-hidden">
                <TransformWrapper
                  initialScale={1}
                  minScale={0.1}
                  maxScale={8}
                  centerOnInit
                  limitToBounds={false}
                  wheel={{ smoothStep: 0.1 }}
                  panning={{ velocityDisabled: true }}
                >
                  <ZoomControls />
                  <TransformComponent
                    wrapperClass="!w-full !h-full"
                    contentClass="!w-full !h-full flex items-center justify-center"
                  >
                    <div
                      className={cn(
                        "mermaid-diagram-fullscreen p-8",
                        "[&_svg]:max-w-none [&_svg]:h-auto",
                        isDark ? "" : "[&_svg]:filter [&_svg]:drop-shadow-lg",
                      )}
                      dangerouslySetInnerHTML={{ __html: renderState.svg }}
                    />
                  </TransformComponent>
                </TransformWrapper>
              </div>
            )}

            <div className="absolute bottom-6 right-4 text-white/50 text-xs z-10">
              Scroll to zoom | Drag to pan | Esc to close
            </div>
          </DialogPrimitive.Content>
        </DialogPortal>
      </Dialog>
    </>
  )
})

function looksComplete(code: string): boolean {
  if (code.trim().length < 20) return false

  const opens = {
    "[": (code.match(/\[/g) || []).length,
    "{": (code.match(/\{/g) || []).length,
    "(": (code.match(/\(/g) || []).length,
  }
  const closes = {
    "]": (code.match(/\]/g) || []).length,
    "}": (code.match(/\}/g) || []).length,
    ")": (code.match(/\)/g) || []).length,
  }

  if (opens["["] > closes["]"]) return false
  if (opens["{"] > closes["}"]) return false
  if (opens["("] > closes[")"]) return false

  const trimmed = code.trim()
  if (trimmed.endsWith("--") || trimmed.endsWith("->") || trimmed.endsWith("->>")) return false
  if (trimmed.endsWith(":")) return false

  return true
}

function getBlockId(code: string): string {
  const firstLine = code.split("\n")[0] || ""
  return firstLine.slice(0, 50)
}

export function MermaidBlock({ code, isStreaming = false }: MermaidBlockProps) {
  const blockId = getBlockId(code)
  const codeComplete = looksComplete(code)

  useEffect(() => {
    if (!isStreaming && codeComplete) {
      finishedStreamingBlocks.add(blockId)
    }
  }, [isStreaming, blockId, codeComplete])

  const hasFinishedBefore = finishedStreamingBlocks.has(blockId)

  if (isStreaming && !hasFinishedBefore && !codeComplete) {
    return <StreamingPlaceholder />
  }

  return <MermaidBlockInner code={code} />
}

MermaidBlock.displayName = "MermaidBlock"
