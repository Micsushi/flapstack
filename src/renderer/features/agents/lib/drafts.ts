import { useState, useEffect } from "react"
import type { UploadedImage, UploadedFile } from "../hooks/use-agents-file-upload"
import type { SelectedTextContext } from "./queue-utils"

export const DRAFTS_STORAGE_KEY = "agent-drafts-global"
export const DRAFT_ID_PREFIX = "draft-"
export const DRAFTS_CHANGE_EVENT = "drafts-changed"
const MAX_DRAFT_STORAGE_BYTES = 4 * 1024 * 1024

const draftBlobUrls = new Map<string, string[]>()

export interface DraftImage {
  id: string
  filename: string
  base64Data: string
  mediaType: string
}

export interface DraftFile {
  id: string
  filename: string
  base64Data: string
  storedPath?: string
  size?: number
  type?: string
}

export interface DraftTextContext {
  id: string
  text: string
  sourceMessageId: string
  replyRole?: "user" | "assistant"
  preview: string
  createdAt: string
}

export interface DraftContent {
  text: string
  updatedAt: number
  images?: DraftImage[]
  files?: DraftFile[]
  textContexts?: DraftTextContext[]
}

export interface DraftProject {
  id: string
  name: string
  path: string
  gitOwner?: string | null
  gitRepo?: string | null
  gitProvider?: string | null
}

export interface NewChatDraft {
  id: string
  text: string
  updatedAt: number
  project?: DraftProject
  isVisible?: boolean
  isOpen?: boolean
  images?: DraftImage[]
  files?: DraftFile[]
  textContexts?: DraftTextContext[]
}

export function resolveNewChatDraftDestination(draft?: NewChatDraft): {
  scope: "global" | "project"
  project?: DraftProject
} {
  return draft?.project ? { scope: "project", project: draft.project } : { scope: "global" }
}

export type NewChatDraftRestoreAction = "none" | "clear" | "restore"

export function getNewChatDraftRestoreAction(
  previousDraftId: string | null,
  selectedDraftId: string | null,
): NewChatDraftRestoreAction {
  if (previousDraftId === selectedDraftId) return "none"
  if (selectedDraftId) return "restore"
  return previousDraftId ? "clear" : "none"
}

export type SubChatDraft = DraftContent

type GlobalDraftsRaw = Record<string, DraftContent | NewChatDraft>

export function emitDraftsChanged(): void {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(DRAFTS_CHANGE_EVENT))
}

export function loadGlobalDrafts(): GlobalDraftsRaw {
  if (typeof window === "undefined") return {}
  try {
    const stored = localStorage.getItem(DRAFTS_STORAGE_KEY)
    return stored ? JSON.parse(stored) : {}
  } catch {
    return {}
  }
}

export function saveGlobalDrafts(drafts: GlobalDraftsRaw): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts))
    emitDraftsChanged()
  } catch {}
}

export function generateDraftId(): string {
  return `${DRAFT_ID_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function isNewChatDraftKey(key: string): boolean {
  return key.startsWith(DRAFT_ID_PREFIX)
}

export function isSubChatDraftKey(key: string): boolean {
  return key.includes(":")
}

export function getNewChatDrafts(): NewChatDraft[] {
  const globalDrafts = loadGlobalDrafts()
  return Object.entries(globalDrafts)
    .filter(([key]) => isNewChatDraftKey(key))
    .map(([id, data]) => ({
      id,
      text: (data as NewChatDraft).text || "",
      updatedAt: data.updatedAt || 0,
      project: (data as NewChatDraft).project,
      isVisible: (data as NewChatDraft).isVisible,
      isOpen: (data as NewChatDraft).isOpen,
    }))
    .filter((draft) => draft.isVisible === true)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getOpenNewChatDrafts(): NewChatDraft[] {
  return getNewChatDrafts().filter((draft) => draft.isOpen !== false)
}

export function countVisibleNewChatDraftsForProject(projectId: string): number {
  return getNewChatDrafts().filter((draft) => draft.project?.id === projectId).length
}

export function saveNewChatDraft(draftId: string, text: string, project?: DraftProject): void {
  const globalDrafts = loadGlobalDrafts()
  if (text.trim()) {
    globalDrafts[draftId] = {
      text,
      updatedAt: Date.now(),
      ...(project && { project }),
    }
  } else {
    delete globalDrafts[draftId]
  }
  saveGlobalDrafts(globalDrafts)
}

export function deleteNewChatDraft(draftId: string): void {
  const globalDrafts = loadGlobalDrafts()
  delete globalDrafts[draftId]
  saveGlobalDrafts(globalDrafts)
}

export function markDraftVisible(draftId: string): void {
  const globalDrafts = loadGlobalDrafts()
  if (globalDrafts[draftId]) {
    ;(globalDrafts[draftId] as NewChatDraft).isVisible = true
    saveGlobalDrafts(globalDrafts)
  }
}

export function closeNewChatDraft(draftId: string): void {
  const globalDrafts = loadGlobalDrafts()
  const draft = globalDrafts[draftId] as NewChatDraft | undefined
  if (!draft) return
  globalDrafts[draftId] = { ...draft, isVisible: true, isOpen: false, updatedAt: Date.now() }
  saveGlobalDrafts(globalDrafts)
}

export function openNewChatDraft(draftId: string): void {
  const globalDrafts = loadGlobalDrafts()
  const draft = globalDrafts[draftId] as NewChatDraft | undefined
  if (!draft) return
  globalDrafts[draftId] = { ...draft, isVisible: true, isOpen: true, updatedAt: Date.now() }
  saveGlobalDrafts(globalDrafts)
}

export function getSubChatDraftKey(chatId: string, subChatId: string): string {
  return `${chatId}:${subChatId}`
}

export function getSubChatDraft(chatId: string, subChatId: string): string | null {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)
  const draft = globalDrafts[key] as DraftContent | undefined
  return draft?.text || null
}

export function saveSubChatDraft(chatId: string, subChatId: string, text: string): void {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)
  if (text.trim()) {
    globalDrafts[key] = { text, updatedAt: Date.now() }
  } else {
    delete globalDrafts[key]
  }
  saveGlobalDrafts(globalDrafts)
}

export function updateSubChatDraftText(chatId: string, subChatId: string, text: string): void {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)
  const existing = globalDrafts[key] as DraftContent | undefined
  if (
    text.trim() ||
    existing?.images?.length ||
    existing?.files?.length ||
    existing?.textContexts?.length
  ) {
    globalDrafts[key] = { ...existing, text, updatedAt: Date.now() }
  } else {
    delete globalDrafts[key]
  }
  saveGlobalDrafts(globalDrafts)
}

export function updateNewChatDraftText(
  draftId: string,
  text: string,
  project?: DraftProject,
): void {
  const globalDrafts = loadGlobalDrafts()
  const existing = globalDrafts[draftId] as NewChatDraft | undefined
  if (
    text.trim() ||
    existing?.images?.length ||
    existing?.files?.length ||
    existing?.textContexts?.length
  ) {
    globalDrafts[draftId] = {
      ...existing,
      text,
      updatedAt: Date.now(),
      isVisible: existing?.isVisible ?? false,
      isOpen: existing?.isOpen ?? true,
      project,
    }
  } else {
    delete globalDrafts[draftId]
  }
  saveGlobalDrafts(globalDrafts)
}

export function updateNewChatDraftDestination(draftId: string, project?: DraftProject): void {
  const globalDrafts = loadGlobalDrafts()
  const existing = globalDrafts[draftId] as NewChatDraft | undefined
  if (!existing) return

  globalDrafts[draftId] = {
    ...existing,
    project,
    updatedAt: Date.now(),
  }
  saveGlobalDrafts(globalDrafts)
}

export function clearSubChatDraft(chatId: string, subChatId: string): void {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)
  const draft = globalDrafts[key] as DraftContent | undefined

  if (draft?.images) {
    draft.images.forEach((img) => revokeDraftBlobUrls(img.id))
  }
  if (draft?.files) {
    draft.files.forEach((file) => revokeDraftBlobUrls(file.id))
  }

  delete globalDrafts[key]
  saveGlobalDrafts(globalDrafts)
}

export function buildDraftsCache(): Record<string, string> {
  const globalDrafts = loadGlobalDrafts()
  const cache: Record<string, string> = {}
  for (const [key, value] of Object.entries(globalDrafts)) {
    if ((value as DraftContent)?.text) {
      cache[key] = (value as DraftContent).text
    }
  }
  return cache
}

export function useNewChatDrafts(): NewChatDraft[] {
  const [drafts, setDrafts] = useState<NewChatDraft[]>(() => getNewChatDrafts())

  useEffect(() => {
    const handleChange = (e?: Event) => {
      if (e instanceof StorageEvent) {
        if (e.key !== DRAFTS_STORAGE_KEY) return
      }

      const newDrafts = getNewChatDrafts()
      setDrafts((prev) => {
        if (prev.length !== newDrafts.length) return newDrafts
        const prevIds = prev
          .map((d) => d.id)
          .sort()
          .join(",")
        const newIds = newDrafts
          .map((d) => d.id)
          .sort()
          .join(",")
        if (prevIds !== newIds) return newDrafts
        const prevContents = prev
          .map((d) => `${d.id}:${d.text}:${d.project?.id ?? "global"}:${d.isOpen !== false}`)
          .sort()
          .join("|")
        const newContents = newDrafts
          .map((d) => `${d.id}:${d.text}:${d.project?.id ?? "global"}:${d.isOpen !== false}`)
          .sort()
          .join("|")
        if (prevContents !== newContents) return newDrafts
        return prev
      })
    }

    window.addEventListener(DRAFTS_CHANGE_EVENT, handleChange)
    window.addEventListener("storage", handleChange)

    return () => {
      window.removeEventListener(DRAFTS_CHANGE_EVENT, handleChange)
      window.removeEventListener("storage", handleChange)
    }
  }, [])

  return drafts
}

export function useSubChatDraftsCache(): Record<string, string> {
  const [draftsCache, setDraftsCache] = useState<Record<string, string>>(() => {
    if (typeof window === "undefined") return {}
    return buildDraftsCache()
  })

  useEffect(() => {
    const handleChange = () => {
      const newCache = buildDraftsCache()
      setDraftsCache(newCache)
    }

    window.addEventListener(DRAFTS_CHANGE_EVENT, handleChange)
    window.addEventListener("storage", handleChange)

    return () => {
      window.removeEventListener(DRAFTS_CHANGE_EVENT, handleChange)
      window.removeEventListener("storage", handleChange)
    }
  }, [])

  return draftsCache
}

export function useSubChatDraft(parentChatId: string | null, subChatId: string): string | null {
  const draftsCache = useSubChatDraftsCache()

  if (!parentChatId) return null
  const key = getSubChatDraftKey(parentChatId, subChatId)
  return draftsCache[key] || null
}

export function estimateDraftSize(draft: DraftContent | NewChatDraft): number {
  return JSON.stringify(draft).length * 2
}

function wouldExceedStorageLimit(
  existingDrafts: GlobalDraftsRaw,
  newDraft: DraftContent | NewChatDraft,
): boolean {
  const existingSize = JSON.stringify(existingDrafts).length * 2
  const newSize = estimateDraftSize(newDraft)
  return existingSize + newSize > MAX_DRAFT_STORAGE_BYTES
}

async function blobUrlToBase64(blobUrl: string): Promise<string> {
  const response = await fetch(blobUrl)
  const blob = await response.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = reader.result as string
      const base64 = result.split(",")[1]
      resolve(base64 || "")
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export function toDraftImage(img: UploadedImage): DraftImage | null {
  if (!img.base64Data) return null
  return {
    id: img.id,
    filename: img.filename,
    base64Data: img.base64Data,
    mediaType: img.mediaType || "image/png",
  }
}

export async function toDraftFile(file: UploadedFile): Promise<DraftFile | null> {
  if (!file.url) return null
  try {
    const base64Data = await blobUrlToBase64(file.url)
    return {
      id: file.id,
      filename: file.filename,
      base64Data,
      storedPath: file.storedPath,
      size: file.size,
      type: file.type,
    }
  } catch (err) {
    console.error("[drafts] Failed to convert file to base64:", err)
    return null
  }
}

export function toDraftTextContext(ctx: SelectedTextContext): DraftTextContext {
  return {
    id: ctx.id,
    text: ctx.text,
    sourceMessageId: ctx.sourceMessageId,
    replyRole: ctx.replyRole,
    preview: ctx.preview,
    createdAt: ctx.createdAt instanceof Date ? ctx.createdAt.toISOString() : String(ctx.createdAt),
  }
}

export function revokeDraftBlobUrls(draftId: string): void {
  const urls = draftBlobUrls.get(draftId)
  if (urls) {
    urls.forEach((url) => URL.revokeObjectURL(url))
    draftBlobUrls.delete(draftId)
  }
}

export function revokeAllDraftBlobUrls(): void {
  draftBlobUrls.forEach((urls) => {
    urls.forEach((url) => URL.revokeObjectURL(url))
  })
  draftBlobUrls.clear()
}

export function fromDraftImage(draft: DraftImage): UploadedImage | null {
  if (!draft.base64Data) return null
  try {
    const byteCharacters = atob(draft.base64Data)
    const byteNumbers = new Array(byteCharacters.length)
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i)
    }
    const byteArray = new Uint8Array(byteNumbers)
    const blob = new Blob([byteArray], { type: draft.mediaType })
    const url = URL.createObjectURL(blob)

    const existing = draftBlobUrls.get(draft.id) || []
    draftBlobUrls.set(draft.id, [...existing, url])

    return {
      id: draft.id,
      filename: draft.filename,
      url,
      base64Data: draft.base64Data,
      mediaType: draft.mediaType,
      isLoading: false,
    }
  } catch (err) {
    console.error("[drafts] Failed to restore image:", err)
    return null
  }
}

export function fromDraftFile(draft: DraftFile): UploadedFile | null {
  if (!draft.base64Data) return null
  try {
    const byteCharacters = atob(draft.base64Data)
    const byteNumbers = new Array(byteCharacters.length)
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i)
    }
    const byteArray = new Uint8Array(byteNumbers)
    const blob = new Blob([byteArray], {
      type: draft.type || "application/octet-stream",
    })
    const url = URL.createObjectURL(blob)

    const existing = draftBlobUrls.get(draft.id) || []
    draftBlobUrls.set(draft.id, [...existing, url])

    return {
      id: draft.id,
      filename: draft.filename,
      url,
      storedPath: draft.storedPath,
      size: draft.size,
      type: draft.type,
      isLoading: false,
    }
  } catch (err) {
    console.error("[drafts] Failed to restore file:", err)
    return null
  }
}

export function fromDraftTextContext(draft: DraftTextContext): SelectedTextContext {
  return {
    id: draft.id,
    text: draft.text,
    sourceMessageId: draft.sourceMessageId,
    replyRole: draft.replyRole,
    preview: draft.preview,
    createdAt: new Date(draft.createdAt),
  }
}

export interface FullDraftData {
  text: string | null
  images: UploadedImage[]
  files: UploadedFile[]
  textContexts: SelectedTextContext[]
}

export function getSubChatDraftFull(chatId: string, subChatId: string): FullDraftData | null {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)
  const draft = globalDrafts[key] as DraftContent | undefined

  if (!draft) return null

  return {
    text: draft.text || null,
    images:
      draft.images?.map(fromDraftImage).filter((img): img is UploadedImage => img !== null) ?? [],
    files: draft.files?.map(fromDraftFile).filter((f): f is UploadedFile => f !== null) ?? [],
    textContexts: draft.textContexts?.map(fromDraftTextContext) ?? [],
  }
}

export async function saveSubChatDraftWithAttachments(
  chatId: string,
  subChatId: string,
  text: string,
  options?: {
    images?: UploadedImage[]
    files?: UploadedFile[]
    textContexts?: SelectedTextContext[]
  },
): Promise<{ success: boolean; error?: string }> {
  const globalDrafts = loadGlobalDrafts()
  const key = getSubChatDraftKey(chatId, subChatId)

  const hasContent =
    text.trim() ||
    (options?.images?.length ?? 0) > 0 ||
    (options?.files?.length ?? 0) > 0 ||
    (options?.textContexts?.length ?? 0) > 0

  if (!hasContent) {
    delete globalDrafts[key]
    saveGlobalDrafts(globalDrafts)
    return { success: true }
  }

  const draftImages =
    options?.images?.map(toDraftImage).filter((img): img is DraftImage => img !== null) ?? []

  const draftFiles = options?.files
    ? await Promise.all(options.files.map(toDraftFile)).then((results) =>
        results.filter((f): f is DraftFile => f !== null),
      )
    : []

  const draftTextContexts = options?.textContexts?.map(toDraftTextContext) ?? []

  const draft: DraftContent = {
    text,
    updatedAt: Date.now(),
    ...(draftImages.length > 0 && { images: draftImages }),
    ...(draftFiles.length > 0 && { files: draftFiles }),
    ...(draftTextContexts.length > 0 && { textContexts: draftTextContexts }),
  }

  if (wouldExceedStorageLimit(globalDrafts, draft)) {
    console.warn("[drafts] Storage limit would be exceeded, skipping attachment persistence")
    globalDrafts[key] = { text, updatedAt: Date.now() }
    try {
      saveGlobalDrafts(globalDrafts)
      return { success: true, error: "attachments_skipped" }
    } catch {
      return { success: false, error: "storage_full" }
    }
  }

  globalDrafts[key] = draft

  try {
    saveGlobalDrafts(globalDrafts)
    return { success: true }
  } catch (err) {
    console.error("[drafts] Failed to save draft:", err)
    return { success: false, error: "save_failed" }
  }
}
