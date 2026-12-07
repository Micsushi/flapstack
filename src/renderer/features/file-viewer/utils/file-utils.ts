import { isWindowsFilePath } from "../../../lib/file-target"

export function getFileName(filePath: string): string {
  const parts = filePath.split(isWindowsFilePath(filePath) ? /[\\/]/ : /\//)
  return parts[parts.length - 1] || filePath
}
