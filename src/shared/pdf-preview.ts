export const pdfCopyByteLimit = 20 * 1024 * 1024

export const pdfPreviewLimits = {
  bytes: 10 * 1024 * 1024,
  pages: 100,
  pagePoints: 14_400,
  axis: 2048,
  pixels: 4_000_000,
  openMs: 5000,
  renderMs: 4000,
} as const

export type PdfFailure = "invalid" | "password" | "pages" | "dimensions" | "timeout" | "unavailable"
export type PdfRequest = { type: "open"; bytes: Uint8Array } | { type: "render"; page: number }
export type PdfReply =
  | { type: "opened"; pages: number }
  | { type: "page"; page: number; image: ImageBitmap }
  | { type: "failed"; reason: PdfFailure }
