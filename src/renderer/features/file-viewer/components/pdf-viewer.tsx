import { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { trpc, trpcClient } from "@/lib/trpc"
import { toRootedFileTarget } from "../../../lib/file-target"
import {
  pdfCopyByteLimit,
  pdfPreviewLimits,
  type PdfFailure,
  type PdfReply,
  type PdfRequest,
} from "../../../../shared/pdf-preview"

const failureMessages = {
  "too-large": "This PDF exceeds the 10 MB preview limit.",
  "not-found": "This PDF could not be found.",
  invalid: "This PDF could not be rendered.",
  password: "This PDF is password protected.",
  pages: "This PDF exceeds the 100-page preview limit.",
  dimensions: "This PDF page exceeds the preview size limit.",
  timeout: "The PDF preview timed out.",
  unavailable: "PDF preview is unavailable.",
}

type ViewState =
  | { status: "loading" }
  | { status: "failed"; reason: PdfFailure }
  | { status: "page"; page: number; pages: number; rendering: boolean }

export function PdfViewer({ filePath, projectPath }: { filePath: string; projectPath: string }) {
  const target = useMemo(() => toRootedFileTarget(projectPath, filePath), [filePath, projectPath])
  const source = trpc.files.readPdfPreview.useQuery(
    target ?? { rootPath: projectPath, relativePath: "invalid" },
    { enabled: !!target, retry: false },
  )
  const data = source.data
  const pane = useRef<HTMLElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const changePage = useRef<(page: number) => void>(() => undefined)
  const [view, setView] = useState<ViewState>({ status: "loading" })
  const savePending = useRef(false)
  const [saveState, setSaveState] = useState<"saving" | "saved" | "unsaved" | "too-large" | null>(
    null,
  )
  useEffect(() => {
    if (!data?.ok) return
    let worker: Worker | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    let pages = 0
    let renderedPage = 0
    let renderingPage = 0
    setView({ status: "loading" })

    const stop = () => {
      stopped = true
      clearTimeout(timer)
      worker?.terminate()
      changePage.current = () => undefined
    }
    const fail = (reason: PdfFailure) => {
      stop()
      setView({ status: "failed", reason })
    }
    const run = (request: PdfRequest, milliseconds: number, transfer?: Transferable[]) => {
      clearTimeout(timer)
      timer = setTimeout(() => fail("timeout"), milliseconds)
      try {
        worker?.postMessage(request, transfer ?? [])
      } catch {
        fail("unavailable")
      }
    }
    const requestPage = (page: number) => {
      if (stopped || renderingPage || page < 1 || page > pages || renderedPage === page) return
      renderingPage = page
      if (renderedPage) setView({ status: "page", page: renderedPage, pages, rendering: true })
      run({ type: "render", page }, pdfPreviewLimits.renderMs)
    }

    try {
      const bytes = Uint8Array.from(atob(data.data), (char) => char.charCodeAt(0))
      if (bytes.byteLength !== data.byteLength || bytes.byteLength > pdfPreviewLimits.bytes) {
        fail("invalid")
        return stop
      }
      worker = new Worker(new URL("./pdf-render.worker.ts", import.meta.url), { type: "module" })
      worker.onerror = () => fail("unavailable")
      worker.onmessageerror = () => fail("unavailable")
      worker.onmessage = ({ data: reply }: MessageEvent<PdfReply>) => {
        if (reply.type === "page") {
          try {
            if (stopped || reply.page !== renderingPage) return
            const element = canvas.current
            const context = element?.getContext("2d")
            if (!element || !context) return fail("unavailable")
            clearTimeout(timer)
            element.width = reply.image.width
            element.height = reply.image.height
            context.drawImage(reply.image, 0, 0)
            renderedPage = renderingPage
            renderingPage = 0
            setView({ status: "page", page: renderedPage, pages, rendering: false })
          } finally {
            reply.image.close()
          }
          return
        }
        if (stopped) return
        if (reply.type === "failed") return fail(reply.reason)
        if (reply.type === "opened") {
          pages = reply.pages
          requestPage(1)
        }
      }
      changePage.current = requestPage
      run({ type: "open", bytes }, pdfPreviewLimits.openMs, [bytes.buffer])
    } catch {
      fail("unavailable")
    }
    return stop
  }, [data])

  const error =
    !target || source.isError
      ? "unavailable"
      : data && !data.ok
        ? data.reason
        : view.status === "failed"
          ? view.reason
          : null
  const page = view.status === "page" ? view : null
  const canReadCopy =
    data && !data.ok && data.reason === "too-large" && data.byteLength <= pdfCopyByteLimit
  const canSave =
    target && !source.isError && (canReadCopy || (data?.ok && view.status === "failed"))

  const savePdf = async () => {
    if (!canSave || savePending.current) return
    savePending.current = true
    setSaveState("saving")
    try {
      const pdf = data?.ok ? data : await trpcClient.files.readPdfCopy.query(target)
      if (!pane.current) return
      if (!pdf.ok) {
        setSaveState(pdf.reason === "too-large" ? "too-large" : "unsaved")
        return
      }
      const result = await window.desktopApi.saveFile({
        base64Data: pdf.data,
        filename: target.relativePath.split(/[/\\]/).at(-1) || "document.pdf",
        filters: [{ name: "PDF documents", extensions: ["pdf"] }],
      })
      if (pane.current) setSaveState(result.success ? "saved" : "unsaved")
    } finally {
      savePending.current = false
    }
  }

  return (
    <section
      ref={pane}
      className="flex min-h-0 flex-1 flex-col overflow-auto px-4 py-3"
      aria-label="PDF preview"
    >
      {error ? (
        <div className="space-y-2">
          <p role="status" className="text-sm text-muted-foreground">
            {failureMessages[error]}
          </p>
          {canSave && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-disabled={saveState === "saving"}
                onClick={() => {
                  savePdf().catch(() => {
                    if (pane.current) setSaveState("unsaved")
                  })
                }}
              >
                Save PDF…
              </Button>
              {saveState === "saving" && <p role="status">Saving PDF copy…</p>}
              {saveState === "saved" && <p role="status">PDF copy saved.</p>}
              {saveState === "unsaved" && <p role="status">PDF copy wasn’t saved.</p>}
              {saveState === "too-large" && (
                <p role="status">This PDF exceeds the 20 MB copy limit.</p>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          {!page && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading PDF preview…
            </p>
          )}
          {page && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-disabled={page.page === 1 || page.rendering}
                onClick={() => changePage.current(page.page - 1)}
              >
                Previous
              </Button>
              <span className="text-sm" role="status">
                Page {page.page} of {page.pages}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-disabled={page.page === page.pages || page.rendering}
                onClick={() => changePage.current(page.page + 1)}
              >
                Next
              </Button>
            </div>
          )}
          <canvas
            ref={canvas}
            className="h-auto max-w-full rounded-sm bg-white"
            hidden={!page}
            role="img"
            aria-label={page ? `PDF page ${page.page} of ${page.pages}` : undefined}
          />
        </>
      )}
    </section>
  )
}
