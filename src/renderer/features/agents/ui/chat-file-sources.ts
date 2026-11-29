export type ChatFileMessage = { id: string; parts?: readonly unknown[] }
export type SentChatFile = {
  key: string
  name: string
  image: boolean
  mimeType?: string
  base64?: string
  url?: string
  size?: number
  attachmentId?: string
}

const rasterImage = /^image\/(?:png|jpeg|gif|webp)$/i
const imageData = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/i

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

export function listSentChatFiles(messages: readonly ChatFileMessage[]): SentChatFile[] {
  return messages
    .slice()
    .reverse()
    .flatMap((message) =>
      (message.parts ?? []).flatMap((part, index) => {
        const item = asRecord(part)
        if (item.type !== "data-image" && item.type !== "data-file" && item.type !== "file")
          return []
        const fields = item.type === "file" ? item : asRecord(item.data)
        const url = typeof fields.url === "string" ? fields.url : undefined
        const embedded = url?.match(imageData)
        const mimeType = typeof fields.mediaType === "string" ? fields.mediaType : embedded?.[1]
        const image = item.type === "data-image" || !!mimeType?.startsWith("image/")
        const name =
          typeof fields.filename === "string" && fields.filename
            ? fields.filename
            : image
              ? "Image"
              : "Attachment"
        const base64 = typeof fields.base64Data === "string" ? fields.base64Data : embedded?.[2]
        return [
          {
            key: `${message.id}:${index}`,
            name,
            image,
            mimeType,
            base64,
            url: url?.startsWith("blob:") ? url : undefined,
            size: typeof fields.size === "number" ? fields.size : undefined,
            attachmentId: typeof fields.attachmentId === "string" ? fields.attachmentId : undefined,
          },
        ]
      }),
    )
}

export function sentImagePreview(file: SentChatFile): string | undefined {
  if (!file.image || !file.mimeType || !rasterImage.test(file.mimeType)) return
  return file.base64 ? `data:${file.mimeType};base64,${file.base64}` : file.url
}

export async function findSavedCopies(
  files: readonly SentChatFile[],
  saved: readonly { id: string; name: string; byteLength: number | null; sha256: string | null }[],
) {
  const hashesByName = new Map<string, Set<string>>()
  const ids = new Set(saved.map(({ id }) => id))
  for (const file of saved) {
    if (!file.sha256 || file.byteLength === null) continue
    const key = JSON.stringify([file.name, file.byteLength])
    const hashes = hashesByName.get(key) ?? new Set()
    hashes.add(file.sha256)
    hashesByName.set(key, hashes)
  }
  const hidden = new Set<string>()
  for (const file of files) {
    if (file.attachmentId && ids.has(file.attachmentId)) {
      hidden.add(file.key)
      continue
    }
    const size = file.base64
      ? Math.floor((file.base64.length * 3) / 4) -
        (file.base64.endsWith("==") ? 2 : file.base64.endsWith("=") ? 1 : 0)
      : file.size
    const candidates = hashesByName.get(JSON.stringify([file.name, size]))
    if (!candidates || (!file.base64 && !file.url)) continue
    try {
      const bytes = file.base64
        ? Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0)).buffer
        : await (await fetch(file.url!)).arrayBuffer()
      const hash = await crypto.subtle.digest("SHA-256", bytes)
      const hex = Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")
      if (candidates.has(hex)) hidden.add(file.key)
    } catch {
      // A temporary draft URL may be unavailable after reopening the chat.
    }
  }
  return hidden
}
