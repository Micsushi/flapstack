import { isWindowsFilePath } from "../../../lib/file-target"

export function getFileName(filePath: string): string {
  const parts = filePath.split(isWindowsFilePath(filePath) ? /[\\/]/ : /\//)
  return parts[parts.length - 1] || filePath
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function getFileExtension(filePath: string): string {
  const parts = filePath.split(".")
  return parts.length > 1 ? `.${parts[parts.length - 1].toLowerCase()}` : ""
}
