import { isAbsolute, join, relative, resolve, sep } from "node:path"

export function attachmentRootForUserData(userDataPath: string): string {
  return join(userDataPath, "attachments")
}

export function attachmentRelativeStoragePath(attachmentId: string, name: string): string {
  return join(attachmentId, name)
}

export function relativeStoredAttachmentPath(rootPath: string, storedPath: string): string | null {
  if (!isAbsolute(storedPath)) return null
  const path = relative(rootPath, resolve(storedPath))
  return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path) ? path : null
}
