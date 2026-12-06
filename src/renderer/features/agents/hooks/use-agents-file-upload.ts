import { useState, useCallback } from "react"

export interface UploadedImage {
  id: string
  filename: string
  url: string
  base64Data?: string
  isLoading: boolean
  mediaType?: string
}

export interface UploadedFile {
  id: string
  filename: string
  url: string
  storedPath?: string
  isLoading: boolean
  size?: number
  type?: string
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

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = reader.result as string
      const base64 = result.split(",")[1]
      resolve(base64 || "")
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export function useAgentsFileUpload() {
  const [images, setImages] = useState<UploadedImage[]>([])
  const [files, setFiles] = useState<UploadedFile[]>([])
  const [uploadCount, setUploadCount] = useState(0)

  const handleAddAttachments = useCallback(
    async (inputFiles: File[], persistFiles?: (files: File[]) => Promise<Map<File, string>>) => {
      setUploadCount((count) => count + 1)
      try {
        const storedPaths = await persistFiles?.(inputFiles)

        const imageFiles = inputFiles.filter((f) => f.type.startsWith("image/"))
        const otherFiles = inputFiles.filter((f) => !f.type.startsWith("image/"))

        const newImages: UploadedImage[] = await Promise.all(
          imageFiles.map(async (file) => {
            const id = crypto.randomUUID()
            const filename = file.name || `screenshot-${Date.now()}.png`
            const mediaType = file.type || "image/png"
            const url = URL.createObjectURL(file)

            let base64Data: string | undefined
            try {
              base64Data = await fileToBase64(file)
            } catch (err) {
              console.error("[useAgentsFileUpload] Failed to convert image to base64:", err)
            }

            return {
              id,
              filename,
              url,
              base64Data,
              isLoading: false,
              mediaType,
            }
          }),
        )

        const newFiles: UploadedFile[] = otherFiles
          .filter((file) => !storedPaths || storedPaths.has(file))
          .map((file) => ({
            id: crypto.randomUUID(),
            filename: file.name,
            url: URL.createObjectURL(file),
            storedPath: storedPaths?.get(file),
            isLoading: false,
            size: file.size,
            type: file.type,
          }))

        setImages((prev) => [...prev, ...newImages])
        setFiles((prev) => [...prev, ...newFiles])
      } finally {
        setUploadCount((count) => count - 1)
      }
    },
    [],
  )

  const removeImage = useCallback((id: string) => {
    setImages((prev) => prev.filter((img) => img.id !== id))
  }, [])

  const removeFile = useCallback((id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id))
  }, [])

  const clearImages = useCallback(() => {
    setImages([])
  }, [])

  const clearFiles = useCallback(() => {
    setFiles([])
  }, [])

  const clearAll = useCallback(() => {
    setImages([])
    setFiles([])
  }, [])

  const setImagesFromDraft = useCallback((draftImages: UploadedImage[]) => {
    setImages(draftImages)
  }, [])

  const setFilesFromDraft = useCallback((draftFiles: UploadedFile[]) => {
    setFiles(draftFiles)
  }, [])

  return {
    images,
    files,
    handleAddAttachments,
    removeImage,
    removeFile,
    clearImages,
    clearFiles,
    clearAll,
    isUploading: uploadCount > 0,
    setImagesFromDraft,
    setFilesFromDraft,
  }
}
