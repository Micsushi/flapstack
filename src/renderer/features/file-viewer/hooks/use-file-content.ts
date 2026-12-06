import { useMemo } from "react"
import { trpc } from "../../../lib/trpc"
import { toRootedFileTarget } from "../../../lib/file-target"
import { useFileChangeRefresh } from "./use-file-change-refresh"

export type FileLoadError =
  "not-found" | "too-large" | "binary" | "unsupported-encoding" | "unknown"

export interface FileContentResult {
  content: string | null
  isLoading: boolean
  error: FileLoadError | null
  byteLength: number | null
}

export function getErrorMessage(error: FileLoadError): string {
  switch (error) {
    case "not-found":
      return "File not found"
    case "too-large":
      return "File is too large to display (max 2 MB)"
    case "binary":
      return "Cannot display binary file"
    case "unsupported-encoding":
      return "This preview requires UTF-8. Open the file in an external editor."
    case "unknown":
    default:
      return "Failed to load file"
  }
}

export function useFileContent(
  projectPath: string | null,
  filePath: string | null,
): FileContentResult {
  const fileTarget = useMemo(
    () => toRootedFileTarget(projectPath, filePath),
    [projectPath, filePath],
  )
  const enabled = !!fileTarget

  const { data, isLoading, error, refetch } = trpc.files.readTextFile.useQuery(
    fileTarget ?? { rootPath: projectPath || "invalid", relativePath: "invalid" },
    {
      enabled,
      staleTime: 30000,
      refetchOnWindowFocus: false,
    },
  )

  useFileChangeRefresh(fileTarget, refetch)

  return useMemo((): FileContentResult => {
    if (!enabled) {
      return { content: null, isLoading: false, error: null, byteLength: null }
    }

    if (isLoading) {
      return { content: null, isLoading: true, error: null, byteLength: null }
    }

    if (error) {
      const errorMessage = error.message?.toLowerCase() || ""
      const isNotFound =
        errorMessage.includes("enoent") ||
        errorMessage.includes("not found") ||
        errorMessage.includes("no such file")
      return {
        content: null,
        isLoading: false,
        error: isNotFound ? "not-found" : "unknown",
        byteLength: null,
      }
    }

    if (!data) {
      return { content: null, isLoading: false, error: "unknown", byteLength: null }
    }

    if (data.ok) {
      return {
        content: data.content,
        isLoading: false,
        error: null,
        byteLength: data.byteLength,
      }
    }

    return {
      content: null,
      isLoading: false,
      error: data.reason,
      byteLength: null,
    }
  }, [enabled, isLoading, error, data])
}
