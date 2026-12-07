import {
  AnnotationMode,
  PasswordException,
  PDFWorker,
  getDocument,
  type PDFDocumentProxy,
} from "pdfjs-dist"
import { WorkerMessageHandler } from "pdfjs-dist/build/pdf.worker.min.mjs"
import { pdfPreviewLimits, type PdfReply, type PdfRequest } from "../../../../shared/pdf-preview"

type CanvasEntry = { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D }

class PreviewDimensionError extends Error {}

function checkCanvas(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > pdfPreviewLimits.axis ||
    height > pdfPreviewLimits.axis ||
    width * height > pdfPreviewLimits.pixels
  )
    throw new PreviewDimensionError()
}

class PreviewCanvasFactory {
  getNoAlphaContext(canvas: OffscreenCanvas) {
    const context = canvas.getContext("2d", { alpha: false })
    if (!context) throw new Error("Canvas unavailable")
    return context
  }
  create(width: number, height: number): CanvasEntry {
    checkCanvas(width, height)
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Canvas unavailable")
    return { canvas, context }
  }

  reset({ canvas }: CanvasEntry, width: number, height: number) {
    checkCanvas(width, height)
    canvas.width = width
    canvas.height = height
  }

  destroy({ canvas }: CanvasEntry) {
    canvas.width = 0
    canvas.height = 0
  }
}

class PreviewBinaryDataFactory {
  fetch() {
    throw new Error("External PDF data is unavailable")
  }
}

class PreviewFilterFactory {
  addFilter(maps: unknown) {
    if (!maps) return "none"
    throw new Error("PDF transfer map unavailable")
  }
  destroy() {}
}

const canvasFactory = new PreviewCanvasFactory()
const scope = globalThis as unknown as {
  fonts: FontFaceSet
  onmessage: ((event: MessageEvent<PdfRequest>) => void) | null
  postMessage(reply: PdfReply, transfer?: Transferable[]): void
}
let document: PDFDocumentProxy | undefined
let working = false

async function open(bytes: Uint8Array) {
  if (document || bytes.byteLength > pdfPreviewLimits.bytes) throw new Error("Invalid PDF")
  const { port1, port2 } = new MessageChannel()
  // Why: A private channel keeps parsing and all fallback work inside this terminable worker.
  WorkerMessageHandler.initializeFromPort(port1)
  port1.start()
  port2.start()
  const loading = getDocument({
    data: bytes,
    worker: PDFWorker.create({ port: port2 as unknown as Worker }),
    ownerDocument: { fonts: scope.fonts } as Document,
    CanvasFactory: PreviewCanvasFactory,
    BinaryDataFactory: PreviewBinaryDataFactory,
    FilterFactory: PreviewFilterFactory,
    disableWorkerRendering: true,
    useWorkerFetch: false,
    useWasm: false,
    enableXfa: false,
    stopAtErrors: true,
    maxImageSize: pdfPreviewLimits.pixels,
    canvasMaxAreaInBytes: pdfPreviewLimits.pixels * 4,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
  })
  const password = Promise.withResolvers<never>()
  loading.onPassword = () => password.reject(new PasswordException("Encrypted PDF", 1))
  document = await Promise.race([loading.promise, password.promise])
  if (document.numPages < 1 || document.numPages > pdfPreviewLimits.pages) {
    scope.postMessage({ type: "failed", reason: "pages" })
    return
  }
  scope.postMessage({ type: "opened", pages: document.numPages })
}

async function draw(pageNumber: number) {
  if (
    !document ||
    !Number.isInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > document.numPages
  )
    throw new Error("Invalid PDF page")
  const page = await document.getPage(pageNumber)
  const { width, height } = page.getViewport({ scale: 1 })
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > pdfPreviewLimits.pagePoints ||
    height > pdfPreviewLimits.pagePoints
  )
    throw new PreviewDimensionError()
  const viewport = page.getViewport({
    scale: Math.min(
      1.5,
      pdfPreviewLimits.axis / width,
      pdfPreviewLimits.axis / height,
      Math.sqrt(pdfPreviewLimits.pixels / (width * height)),
    ),
  })
  const target = canvasFactory.create(
    Math.max(1, Math.floor(viewport.width)),
    Math.max(1, Math.floor(viewport.height)),
  )
  try {
    await page.render({
      canvas: target.canvas as unknown as HTMLCanvasElement,
      viewport,
      annotationMode: AnnotationMode.DISABLE,
    }).promise
    const image = target.canvas.transferToImageBitmap()
    scope.postMessage({ type: "page", page: pageNumber, image }, [image])
  } finally {
    canvasFactory.destroy(target)
    page.cleanup()
  }
}

scope.onmessage = ({ data }) => {
  if (working || (data.type !== "open" && data.type !== "render")) return
  working = true
  void (data.type === "open" ? open(data.bytes) : draw(data.page))
    .catch((error: unknown) => {
      scope.postMessage({
        type: "failed",
        reason:
          error instanceof PasswordException
            ? "password"
            : error instanceof PreviewDimensionError
              ? "dimensions"
              : "invalid",
      })
    })
    .finally(() => {
      working = false
    })
}
