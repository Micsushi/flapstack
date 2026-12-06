import { FolderOpen as FolderOpenIcon, Files as FilesIcon } from "lucide-react"
import { trpcClient } from "../../../lib/trpc"
import {
  createMentionProvider,
  type MentionItem,
  type MentionSearchContext,
  type MentionSearchResult,
  MENTION_PREFIXES,
} from "../types"

export interface FileData {
  path: string
  type: "file" | "folder"
  repository: string
  additions?: number
  deletions?: number
}

function getTruncatedPath(path: string): string {
  const parts = path.split("/")
  if (parts.length <= 1) return ""
  return parts.slice(0, -1).join("/")
}

function getFilename(path: string): string {
  return path.split("/").pop() || path
}

export const filesProvider = createMentionProvider<FileData>({
  id: "files",
  name: "Files & Folders",
  category: {
    label: "Files & Folders",
    priority: 100,
  },
  trigger: {
    char: "@",
    position: "standalone",
    allowSpaces: true,
  },
  priority: 100,

  async search(context: MentionSearchContext): Promise<MentionSearchResult<FileData>> {
    const startTime = performance.now()

    if (!context.projectPath) {
      return { items: [], hasMore: false, timing: 0 }
    }

    if (context.signal.aborted) {
      return { items: [], hasMore: false, timing: 0 }
    }

    try {
      const results = await trpcClient.files.search.query({
        projectPath: context.projectPath,
        query: context.query,
        limit: context.limit,
      })

      const items: MentionItem<FileData>[] = results.map((result) => ({
        id: result.id,
        label: result.label,
        description: result.path,
        icon: result.type === "folder" ? "folder" : undefined,
        data: {
          path: result.path,
          type: result.type,
          repository: result.repository,
        },
        metadata: {
          type: result.type,
          truncatedPath: getTruncatedPath(result.path),
          repository: result.repository,
        },
      }))

      if (context.changedFiles && context.changedFiles.length > 0 && !context.query) {
        const changedItems: MentionItem<FileData>[] = context.changedFiles.map((file) => ({
          id: `file:local:${file.path}`,
          label: getFilename(file.path),
          description: file.path,
          data: {
            path: file.path,
            type: "file" as const,
            repository: "local",
            additions: file.additions,
            deletions: file.deletions,
          },
          priority: 200,
          metadata: {
            type: "file" as const,
            truncatedPath: getTruncatedPath(file.path),
            repository: "local",
            diffStats: {
              additions: file.additions,
              deletions: file.deletions,
            },
          },
        }))

        const existingPaths = new Set(items.map((i) => i.data.path))
        const uniqueChangedItems = changedItems.filter((i) => !existingPaths.has(i.data.path))

        items.unshift(...uniqueChangedItems)
      }

      const timing = performance.now() - startTime

      return {
        items,
        hasMore: results.length === context.limit,
        totalCount: results.length,
        timing,
      }
    } catch (error) {
      console.error("[FilesProvider] Search error:", error)
      return {
        items: [],
        hasMore: false,
        warning: "Failed to search files",
        timing: performance.now() - startTime,
      }
    }
  },

  serialize(item: MentionItem<FileData>): string {
    return `@[${item.id}]`
  },

  deserialize(token: string): MentionItem<FileData> | null {
    try {
      if (!token.startsWith(MENTION_PREFIXES.FILE) && !token.startsWith(MENTION_PREFIXES.FOLDER)) {
        return null
      }

      const isFolder = token.startsWith(MENTION_PREFIXES.FOLDER)
      const prefix = isFolder ? MENTION_PREFIXES.FOLDER : MENTION_PREFIXES.FILE

      const rest = token.slice(prefix.length)
      const colonIndex = rest.indexOf(":")
      if (colonIndex === -1) {
        const path = rest
        return {
          id: token,
          label: getFilename(path),
          description: path,
          data: {
            path,
            type: isFolder ? "folder" : "file",
            repository: "local",
          },
          metadata: {
            type: isFolder ? "folder" : "file",
            truncatedPath: getTruncatedPath(path),
            repository: "local",
          },
        }
      }

      const repository = rest.slice(0, colonIndex)
      const path = rest.slice(colonIndex + 1)

      return {
        id: token,
        label: getFilename(path),
        description: path,
        data: {
          path,
          type: isFolder ? "folder" : "file",
          repository,
        },
        metadata: {
          type: isFolder ? "folder" : "file",
          truncatedPath: getTruncatedPath(path),
          repository,
        },
      }
    } catch (error) {
      console.warn(`[FilesProvider] Failed to deserialize token: ${token}`, error)
      return null
    }
  },

  isAvailable(context) {
    return !!context.projectPath
  },
})

export default filesProvider
