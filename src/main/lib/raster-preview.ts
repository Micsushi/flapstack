import sharp from "sharp"

const maxWidthOrHeight = 8192
const maxDecodedPixels = 16_000_000
const maxFrames = 300
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function rasterFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return "png"
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg"
  const prefix = bytes.toString("latin1", 0, 6)
  if (prefix === "GIF87a" || prefix === "GIF89a") return "gif"
  if (prefix.startsWith("RIFF") && bytes.toString("latin1", 8, 12) === "WEBP") return "webp"
  return null
}

function pngFrameCount(bytes: Buffer) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const chunk = bytes.toString("latin1", offset + 4, offset + 8)
    const next = offset + 12 + length
    if (next > bytes.length || chunk === "IDAT") break
    if (chunk === "acTL") return length === 8 ? bytes.readUInt32BE(offset + 8) : 0
    offset = next
  }
  return 1
}

export async function rasterPreviewFailure(
  bytes: Buffer,
  mimeType: string,
): Promise<"invalid-image" | "image-dimensions" | null> {
  const format = rasterFormat(bytes)
  if (!format || mimeType !== `image/${format}`) return "invalid-image"

  try {
    const image = sharp(bytes, {
      animated: true,
      limitInputPixels: maxDecodedPixels,
      failOn: "warning",
    })
    const metadata = await image.metadata()
    const { width, height, pageHeight } = metadata
    const frames = format === "png" ? pngFrameCount(bytes) : (metadata.pages ?? 1)
    if (metadata.format !== format || !width || !height || !frames) return "invalid-image"
    const frameHeight = pageHeight ?? height
    if (
      width > maxWidthOrHeight ||
      frameHeight > maxWidthOrHeight ||
      frames > maxFrames ||
      width * frameHeight * frames > maxDecodedPixels
    )
      return "image-dimensions"

    await image.stats()
    return null
  } catch (error) {
    if (error instanceof Error && error.message.includes("exceeds pixel limit"))
      return "image-dimensions"
    return "invalid-image"
  }
}
