"use client"

import React, { useMemo, useRef, useEffect, useState, useCallback, memo } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { trpc } from "../../../lib/trpc"
import {
  archivePopoverOpenAtom,
  archiveSearchQueryAtom,
  selectedAgentChatIdAtom,
  selectedChatIsRemoteAtom,
} from "../atoms"
import { upsertChatInSidebarOrder } from "../lib/chat-cache-order"
import { showWorkspaceIconAtom, chatSourceModeAtom } from "../../../lib/atoms"
import { useRemoteArchivedChats, useRestoreRemoteChat } from "../../../lib/hooks/use-remote-chats"
import { Input } from "../../../components/ui/input"
import {
  SearchIcon,
  ArchiveIcon,
  UnarchiveIcon,
  GitHubLogo,
  CloudIcon,
  TrashIcon,
} from "../../../components/ui/icons"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { cn } from "../../../lib/utils"
import { toast } from "sonner"

function GitHubAvatar({
  gitOwner,
  className = "h-4 w-4",
}: {
  gitOwner: string
  className?: string
}) {
  const [isLoaded, setIsLoaded] = useState(false)
  const [hasError, setHasError] = useState(false)

  const handleLoad = useCallback(() => setIsLoaded(true), [])
  const handleError = useCallback(() => setHasError(true), [])

  if (hasError) {
    return <GitHubLogo className={cn(className, "text-muted-foreground flex-shrink-0")} />
  }

  return (
    <div className={cn(className, "relative flex-shrink-0")}>
      {!isLoaded && <div className="absolute inset-0 rounded-sm bg-muted" />}
      <img
        src={`https://github.com/${gitOwner}.png?size=64`}
        alt={gitOwner}
        className={cn(
          className,
          "rounded-sm flex-shrink-0",
          isLoaded ? "opacity-100" : "opacity-0",
        )}
        onLoad={handleLoad}
        onError={handleError}
      />
    </div>
  )
}

const formatTime = (dateInput: Date | string) => {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)

  if (diffMins < 1) return "now"
  if (diffMins < 60) return `${diffMins}m`
  if (diffHours < 24) return `${diffHours}h`
  if (diffDays < 7) return `${diffDays}d`
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`
  return `${Math.floor(diffDays / 365)}y`
}

interface NormalizedArchivedChat {
  id: string
  name: string | null
  branch: string | null
  projectId: string | null
  repository: string | null
  gitOwner: string | null
  gitProvider: string | null
  updatedAt: Date | string | null
  archivedAt: Date | string | null
  isRemote: boolean
}

interface ArchiveChatItemProps {
  chat: NormalizedArchivedChat
  index: number
  isSelected: boolean
  isCurrentChat: boolean
  showIcon: boolean
  projectsMap: Map<
    string,
    { gitOwner: string | null; gitRepo: string | null; gitProvider: string | null; name: string }
  >
  stats?: { additions: number; deletions: number }
  onSelect: (id: string) => void
  onRestore: (id: string) => void
  setRef: (index: number, el: HTMLDivElement | null) => void
}

const ArchiveChatItem = memo(function ArchiveChatItem({
  chat,
  index,
  isSelected,
  isCurrentChat,
  showIcon,
  projectsMap,
  stats,
  onSelect,
  onRestore,
  setRef,
}: ArchiveChatItemProps) {
  const branch = chat.branch
  const project = chat.projectId ? projectsMap.get(chat.projectId) : null
  const gitOwner = chat.gitOwner || project?.gitOwner
  const gitRepo = chat.repository || project?.gitRepo
  const gitProvider = chat.gitProvider || project?.gitProvider
  const isGitHubRepo = gitProvider === "github" && !!gitOwner

  const repoName = gitRepo || project?.name
  const displayText = branch
    ? repoName
      ? `${repoName} • ${branch}`
      : branch
    : repoName || "Local project"

  const handleClick = useCallback(() => {
    onSelect(chat.id)
  }, [onSelect, chat.id])

  const handleRestore = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onRestore(chat.id)
    },
    [onRestore, chat.id],
  )

  const handleRef = useCallback(
    (el: HTMLDivElement | null) => {
      setRef(index, el)
    },
    [setRef, index],
  )

  return (
    <div
      ref={handleRef}
      onClick={handleClick}
      className={cn(
        "w-[calc(100%-8px)] mx-1 text-left min-h-[32px] py-[5px] px-1.5 rounded-md transition-colors duration-75 cursor-pointer group relative",
        "outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70",
        isSelected || isCurrentChat
          ? "dark:bg-neutral-800 bg-accent text-foreground"
          : "text-muted-foreground dark:hover:bg-neutral-800 hover:bg-accent hover:text-foreground",
      )}
    >
      <div className="flex items-start gap-2.5">
        {showIcon && (
          <div className="pt-0.5">
            {isGitHubRepo && gitOwner ? (
              <GitHubAvatar gitOwner={gitOwner} />
            ) : (
              <GitHubLogo
                className={cn(
                  "h-4 w-4 flex-shrink-0 transition-colors duration-75",
                  isSelected ? "text-foreground" : "text-muted-foreground",
                )}
              />
            )}
          </div>
        )}
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <div className="flex items-center gap-1">
            <span className="truncate block text-sm leading-tight flex-1">
              {chat.name || <span className="text-muted-foreground/50">New workspace</span>}
            </span>
            <button
              onClick={handleRestore}
              className="flex-shrink-0 text-muted-foreground hover:text-foreground active:text-foreground transition-[color,transform] duration-150 ease-out active:scale-[0.97]"
              aria-label="Restore chat"
            >
              <UnarchiveIcon className="h-3 w-3" />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground/60 truncate min-w-0">
              {chat.isRemote && <CloudIcon className="h-2.5 w-2.5 flex-shrink-0" />}
              <span className="truncate">{displayText}</span>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0 text-[11px]">
              {stats && (stats.additions > 0 || stats.deletions > 0) && (
                <>
                  <span className="text-green-600 dark:text-green-400">+{stats.additions}</span>
                  <span className="text-red-600 dark:text-red-400">-{stats.deletions}</span>
                </>
              )}
              <span className="text-muted-foreground/60">
                {formatTime(chat.updatedAt ?? new Date())}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
})

interface ArchivePopoverProps {
  trigger: React.ReactNode
}

export const ArchivePopover = memo(function ArchivePopover({ trigger }: ArchivePopoverProps) {
  const [open, setOpen] = useAtom(archivePopoverOpenAtom)
  const [searchQuery, setSearchQuery] = useAtom(archiveSearchQueryAtom)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const popoverContentRef = useRef<HTMLDivElement>(null)
  const chatItemRefs = useRef<(HTMLDivElement | null)[]>([])
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const [selectedChatIsRemote, setSelectedChatIsRemote] = useAtom(selectedChatIsRemoteAtom)
  const setChatSourceMode = useSetAtom(chatSourceModeAtom)
  const showWorkspaceIcon = useAtomValue(showWorkspaceIconAtom)

  const utils = trpc.useUtils()

  const { data: localArchivedChats, isLoading: isLocalLoading } = trpc.chats.listArchived.useQuery(
    {},
    {
      enabled: open,
      staleTime: 5 * 60 * 1000,
      placeholderData: (prev) => prev,
    },
  )

  const { data: remoteArchivedChats, isLoading: isRemoteLoading } = useRemoteArchivedChats()

  const isLoading = isLocalLoading || isRemoteLoading

  const { data: projects } = trpc.projects.list.useQuery(undefined)

  const archivedChatIds = useMemo(() => {
    if (!localArchivedChats) return []
    return localArchivedChats.map((chat) => chat.id)
  }, [localArchivedChats])

  const { data: fileStatsData } = trpc.chats.getFileStats.useQuery(
    { chatIds: archivedChatIds },
    {
      enabled: open && archivedChatIds.length > 0,
      staleTime: 5 * 60 * 1000,
      placeholderData: (prev) => prev,
    },
  )

  const projectsMap = useMemo(() => {
    if (!projects) return new Map()
    return new Map(projects.map((p) => [p.id, p]))
  }, [projects])

  const fileStatsMap = useMemo(() => {
    if (!fileStatsData) return new Map<string, { additions: number; deletions: number }>()
    return new Map(
      fileStatsData.map((s) => [s.chatId, { additions: s.additions, deletions: s.deletions }]),
    )
  }, [fileStatsData])

  const refreshArchivedChats = (includeFileStats = false) => {
    const refreshes = [
      utils.chats.list.invalidate(),
      utils.chats.listArchived.invalidate(),
      utils.chats.archiveSummary.invalidate(),
    ]
    if (includeFileStats) refreshes.push(utils.chats.getFileStats.invalidate())
    Promise.all(refreshes).catch(() => {
      toast.warning("Archived chat lists could not refresh. Reopen the archive to retry.")
    })
  }

  const localRestoreMutation = trpc.chats.restore.useMutation({
    onError: (error) => toast.error(error.message || "Failed to restore chat"),
    onSuccess: (restoredChat) => {
      if (restoredChat) {
        setSelectedChatId(restoredChat.id)
        setSelectedChatIsRemote(false)
        setChatSourceMode("local")
        utils.chats.list.setData({}, (oldData) => {
          return upsertChatInSidebarOrder(oldData, restoredChat)
        })
      }
      refreshArchivedChats()
    },
  })

  const remoteRestoreMutation = useRestoreRemoteChat()

  const deleteArchivedMutation = trpc.chats.deleteArchived.useMutation({
    onSuccess: ({ deletedCount, failedChatIds }) => {
      refreshArchivedChats(true)
      if (failedChatIds.length > 0) {
        toast.warning(
          `Deleted ${deletedCount} archived local ${deletedCount === 1 ? "chat" : "chats"}; ${failedChatIds.length} could not be cleaned up and remain available to retry.`,
        )
      } else {
        toast.success(
          deletedCount === 1
            ? "Deleted 1 archived local chat"
            : `Deleted ${deletedCount} archived local chats`,
        )
      }
    },
    onError: () => {
      toast.error("Failed to delete archived chats")
    },
  })

  const normalizedChats = useMemo((): NormalizedArchivedChat[] => {
    const merged: NormalizedArchivedChat[] = []

    if (localArchivedChats) {
      for (const chat of localArchivedChats) {
        merged.push({
          id: chat.id,
          name: chat.name,
          branch: chat.branch,
          projectId: chat.projectId,
          repository: null,
          gitOwner: null,
          gitProvider: null,
          updatedAt: chat.updatedAt,
          archivedAt: chat.archivedAt,
          isRemote: false,
        })
      }
    }

    if (remoteArchivedChats) {
      for (const chat of remoteArchivedChats) {
        const meta = chat.meta
        const repository = meta?.repository
        const gitOwner = repository?.split("/")[0] ?? null

        merged.push({
          id: `remote_${chat.id}`,
          name: chat.name,
          branch: meta?.branch ?? null,
          projectId: null,
          repository: repository ?? null,
          gitOwner,
          gitProvider: repository ? "github" : null,
          updatedAt: chat.updated_at,
          archivedAt: (chat as unknown as { archived_at?: string }).archived_at ?? null,
          isRemote: true,
        })
      }
    }

    return merged
  }, [remoteArchivedChats, localArchivedChats])

  const filteredChats = useMemo(() => {
    return normalizedChats
      .filter((chat) => {
        if (
          searchQuery.trim() &&
          !(chat.name ?? "").toLowerCase().includes(searchQuery.toLowerCase())
        ) {
          return false
        }
        return true
      })
      .sort((a, b) => {
        const aTime = a.archivedAt ? new Date(a.archivedAt).getTime() : 0
        const bTime = b.archivedAt ? new Date(b.archivedAt).getTime() : 0
        return bTime - aTime
      })
  }, [normalizedChats, searchQuery])

  useEffect(() => {
    if (open) {
      setSearchQuery("")
      setTimeout(() => {
        searchInputRef.current?.focus()
      }, 0)
    }
  }, [open, setSearchQuery])

  useEffect(() => {
    if (open && filteredChats.length > 0) {
      const currentIndex = filteredChats.findIndex((chat) => chat.id === selectedChatId)
      setSelectedIndex(currentIndex >= 0 ? currentIndex : 0)
    }
  }, [open, filteredChats, selectedChatId])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (filteredChats.length === 0) return

      if (e.key === "ArrowDown") {
        e.preventDefault()
        setSelectedIndex((prev) => (prev + 1) % filteredChats.length)
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        setSelectedIndex((prev) => (prev - 1 + filteredChats.length) % filteredChats.length)
      } else if (e.key === "Enter") {
        e.preventDefault()
        const chat = filteredChats[selectedIndex]
        if (chat) {
          if (chat.isRemote) {
            const originalId = chat.id.replace(/^remote_/, "")
            remoteRestoreMutation.mutate(originalId, {
              onSuccess: () => {
                setSelectedChatId(originalId)
                setSelectedChatIsRemote(true)
                setChatSourceMode("sandbox")
              },
            })
            setOpen(false)
          } else {
            localRestoreMutation.mutate({ id: chat.id }, { onSuccess: () => setOpen(false) })
          }
        }
      }
    },
    [
      filteredChats,
      selectedIndex,
      localRestoreMutation,
      remoteRestoreMutation,
      setSelectedChatId,
      setSelectedChatIsRemote,
      setChatSourceMode,
      setOpen,
    ],
  )

  useEffect(() => {
    setSelectedIndex(0)
    chatItemRefs.current = []
  }, [searchQuery])

  useEffect(() => {
    const selectedElement = chatItemRefs.current[selectedIndex]
    if (selectedElement) {
      selectedElement.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      })
    }
  }, [selectedIndex])

  useEffect(() => {
    if (open && normalizedChats && normalizedChats.length === 0) {
      setOpen(false)
    }
  }, [normalizedChats, open, setOpen])

  const handleSelectChat = useCallback(
    (id: string) => {
      const isRemote = id.startsWith("remote_")
      const originalId = isRemote ? id.replace(/^remote_/, "") : id
      setSelectedChatId(originalId)
      setSelectedChatIsRemote(isRemote)
      setChatSourceMode(isRemote ? "sandbox" : "local")
    },
    [setSelectedChatId, setSelectedChatIsRemote, setChatSourceMode],
  )

  const handleRestoreChat = useCallback(
    (id: string) => {
      const isRemote = id.startsWith("remote_")
      if (isRemote) {
        const originalId = id.replace(/^remote_/, "")
        remoteRestoreMutation.mutate(originalId, {
          onSuccess: () => {
            setSelectedChatId(originalId)
            setSelectedChatIsRemote(true)
            setChatSourceMode("sandbox")
          },
        })
      } else {
        localRestoreMutation.mutate({ id })
      }
    },
    [
      localRestoreMutation,
      remoteRestoreMutation,
      setSelectedChatId,
      setSelectedChatIsRemote,
      setChatSourceMode,
    ],
  )

  const handleSetRef = useCallback((index: number, el: HTMLDivElement | null) => {
    chatItemRefs.current[index] = el
  }, [])

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearchQuery(e.target.value)
    },
    [setSearchQuery],
  )

  const localArchivedCount = localArchivedChats?.length ?? 0
  const remoteArchivedCount = remoteArchivedChats?.length ?? 0

  const handleDeleteArchived = useCallback(() => {
    if (localArchivedCount === 0) {
      toast.info("No archived local chats to delete")
      return
    }

    const confirmed = window.confirm(
      `Permanently delete ${localArchivedCount} archived local ${
        localArchivedCount === 1 ? "chat" : "chats"
      } and any related worktrees?`,
    )
    if (!confirmed) return

    deleteArchivedMutation.mutate()
  }, [deleteArchivedMutation, localArchivedCount])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        ref={popoverContentRef}
        side="right"
        align="end"
        sideOffset={8}
        forceDark={false}
        className="w-[250px] h-[400px] p-0 flex flex-col overflow-hidden"
        onKeyDown={handleKeyDown}
        tabIndex={-1}
      >
        <div className="p-1 border-b">
          <div className="relative flex items-center gap-1.5 h-7 px-1.5 rounded-md bg-muted/50">
            <SearchIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <Input
              ref={searchInputRef}
              placeholder="Search..."
              value={searchQuery}
              onChange={handleSearchChange}
              className="h-auto p-0 border-0 bg-transparent text-sm placeholder:text-muted-foreground focus-visible:ring-0 focus-visible:ring-offset-0"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-1">
          {isLoading ? (
            <div className="flex items-center justify-center p-8 text-muted-foreground text-sm">
              Loading...
            </div>
          ) : filteredChats.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center">
              <ArchiveIcon className="h-6 w-6 mb-2 text-muted-foreground opacity-40" />
              <p className="text-xs text-muted-foreground opacity-40 pb-10">No archived agents</p>
            </div>
          ) : (
            filteredChats.map((chat, index) => {
              const chatOriginalId = chat.isRemote ? chat.id.replace(/^remote_/, "") : chat.id
              const isCurrentChat =
                selectedChatId === chatOriginalId && selectedChatIsRemote === chat.isRemote
              return (
                <ArchiveChatItem
                  key={chat.id}
                  chat={chat}
                  index={index}
                  isSelected={index === selectedIndex}
                  isCurrentChat={isCurrentChat}
                  showIcon={showWorkspaceIcon}
                  projectsMap={projectsMap}
                  stats={fileStatsMap.get(chat.id)}
                  onSelect={handleSelectChat}
                  onRestore={handleRestoreChat}
                  setRef={handleSetRef}
                />
              )
            })
          )}
        </div>
        {(localArchivedCount > 0 || remoteArchivedCount > 0) && (
          <div className="border-t p-1">
            <button
              type="button"
              onClick={handleDeleteArchived}
              disabled={localArchivedCount === 0 || deleteArchivedMutation.isPending}
              className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              {deleteArchivedMutation.isPending ? "Deleting..." : "Delete archived local chats"}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
})
