"use client"

import {
  Eye,
  FileText,
  FolderInput,
  ImageIcon,
  MoreHorizontal,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { useSetAtom } from "jotai"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

import { Button } from "../../../components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../../components/ui/alert-dialog"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { Input } from "../../../components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { toRootedFileTarget } from "../../../lib/file-target"
import { fileViewerOpenAtomFamily } from "../atoms"
import {
  findSavedCopies,
  listSentChatFiles,
  sentImagePreview,
  type ChatFileMessage,
  type SentChatFile,
} from "./chat-file-sources"

type ChatFilesPanelProps = {
  chatId: string
  taskId?: string | null
  worktreePath?: string | null
  messages: readonly ChatFileMessage[]
  onClose: () => void
}

function formatKind(kind: string) {
  if (kind === "pasted-text") return "text"
  if (kind === "chat-history") return "history"
  return kind
}

function warnAttachmentRefresh() {
  console.warn("Could not refresh attachments")
}

export function ChatFilesPanel({
  chatId,
  taskId,
  worktreePath,
  messages,
  onClose,
}: ChatFilesPanelProps) {
  const utils = trpc.useUtils()
  const title = useId()
  const panelRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const deleteDialogRef = useRef<HTMLDivElement>(null)
  const deletedIdRef = useRef<string | null>(null)
  const fileViewerAtom = useMemo(() => fileViewerOpenAtomFamily(chatId), [chatId])
  const setFileViewerPath = useSetAtom(fileViewerAtom)
  const [targetPaths, setTargetPaths] = useState<Record<string, string>>({})
  const [previewAttachment, setPreviewAttachment] = useState<{ id: string; name: string } | null>(
    null,
  )
  const [sentPreview, setSentPreview] = useState<SentChatFile | null>(null)
  const [brokenSentPreview, setBrokenSentPreview] = useState(false)
  const [visualPreviewId, setVisualPreviewId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string
    chatId: string
    name: string
    taskId: string | null
  } | null>(null)
  const preview = trpc.attachments.preview.useQuery(
    { id: previewAttachment?.id ?? "" },
    { enabled: Boolean(previewAttachment), retry: false },
  )
  const savedFiles = trpc.attachments.listByChat.useQuery({ chatId })
  const sentFiles = useMemo(() => listSentChatFiles(messages), [messages])
  const [matches, setMatches] = useState<{
    saved: typeof savedFiles.data
    sent: SentChatFile[]
    keys: Set<string>
  } | null>(null)
  useEffect(() => {
    closeRef.current?.focus()
  }, [])
  useEffect(() => {
    const saved = savedFiles.data
    if (!saved?.length || !sentFiles.length) return
    let active = true
    const publishMatches = (keys: Set<string>) => {
      if (active) setMatches({ saved, sent: sentFiles, keys })
    }
    void findSavedCopies(sentFiles, saved)
      .then(publishMatches)
      .catch(() => {
        if (!active) return
        console.warn("Could not match sent files with saved copies")
        publishMatches(new Set())
      })
    return () => {
      active = false
    }
  }, [savedFiles.data, sentFiles])
  const matching =
    Boolean(savedFiles.data?.length && sentFiles.length) &&
    (matches?.saved !== savedFiles.data || matches?.sent !== sentFiles)
  const unmatched = matching
    ? []
    : sentFiles.filter((file) => !savedFiles.data?.length || !matches?.keys.has(file.key))
  const { data: sharedTaskArtifacts = [] } = trpc.attachments.listByTask.useQuery(
    { taskId: taskId ?? "" },
    { enabled: !!taskId },
  )
  const taskArtifacts = sharedTaskArtifacts.filter((artifact) => artifact.chatId !== chatId)
  const { data: taskVisuals = [] } = trpc.visualCapture.listLinked.useQuery(
    { consumerKind: "task", consumerId: taskId ?? "" },
    { enabled: !!taskId },
  )
  const visualPreview = trpc.visualCapture.readLinked.useQuery(
    {
      artifactId: visualPreviewId ?? "00000000-0000-0000-0000-000000000000",
      consumerKind: "task",
      consumerId: taskId ?? "",
    },
    { enabled: Boolean(taskId && visualPreviewId) },
  )

  const promoteMutation = trpc.attachments.promoteToTask.useMutation({
    onSuccess: () => {
      toast.success("Attachment added to task")
      void utils.attachments.listByChat.invalidate({ chatId }).catch(warnAttachmentRefresh)
      if (taskId) {
        void utils.attachments.listByTask.invalidate({ taskId }).catch(warnAttachmentRefresh)
      }
    },
    onError: (error) => toast.error(error.message || "Failed to add attachment to task"),
  })

  const writeMutation = trpc.attachments.writeToWorktree.useMutation({
    onSuccess: (result) => toast.success(`Wrote ${result.targetPath}`),
    onError: (error) => toast.error(error.message || "Failed to write attachment"),
  })

  const deleteMutation = trpc.attachments.delete.useMutation({
    onSuccess: (deleted, variables) => {
      deletedIdRef.current = variables.id
      void utils.attachments.listByChat
        .invalidate({ chatId: variables.chatId })
        .catch(warnAttachmentRefresh)
      if (deleted?.taskId) {
        void utils.attachments.listByTask
          .invalidate({ taskId: deleted.taskId })
          .catch(warnAttachmentRefresh)
      }
      void utils.attachments.preview.reset({ id: variables.id }).catch(warnAttachmentRefresh)
      setDeleteTarget((current) => (current?.id === variables.id ? null : current))
      setPreviewAttachment((current) => (current?.id === variables.id ? null : current))
      toast.success("Saved attachment permanently deleted")
    },
  })

  const viewArtifact = (artifact: (typeof taskArtifacts)[number]) => {
    if (
      !artifact.storedPath &&
      artifact.contentText === null &&
      artifact.sourcePath &&
      toRootedFileTarget(worktreePath, artifact.sourcePath)
    ) {
      setFileViewerPath(artifact.sourcePath)
      return
    }
    setPreviewAttachment({ id: artifact.id, name: artifact.name })
  }

  return (
    <aside
      ref={panelRef}
      aria-labelledby={title}
      className="absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col border-l border-border bg-background md:static md:w-[360px] md:max-w-[45%] md:shrink-0"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !deleteTarget &&
          !previewAttachment &&
          !sentPreview &&
          !visualPreviewId
        ) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2">
        <h2 id={title} className="text-sm font-medium">
          Chat files
        </h2>
        <Button
          ref={closeRef}
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close Chat files"
          onClick={onClose}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {savedFiles.isLoading && (
          <p role="status" className="px-1 text-sm text-muted-foreground">
            Loading files…
          </p>
        )}
        {savedFiles.error && (
          <div role="alert" className="space-y-2 px-1 text-sm text-destructive">
            <p>{savedFiles.error.message}</p>
            <Button size="sm" variant="outline" onClick={() => void savedFiles.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {!savedFiles.isLoading &&
          !savedFiles.error &&
          !savedFiles.data?.length &&
          !sentFiles.length &&
          !taskArtifacts.length &&
          !taskVisuals.length && (
            <p className="px-1 text-sm text-muted-foreground">
              No files or images in this chat yet.
            </p>
          )}
        {!!savedFiles.data?.length && (
          <div className="flex items-center gap-2 px-1 pb-2 text-xs font-medium text-muted-foreground">
            <h3>Saved in this chat</h3>
          </div>
        )}
        {!!savedFiles.data?.length && (
          <ul aria-label="Saved files">
            {savedFiles.data.map((attachment) => {
              const targetPath = targetPaths[attachment.id] ?? attachment.name
              const isTaskAttachment = taskId && attachment.taskId === taskId
              return (
                <li
                  key={attachment.id}
                  className="relative border-b border-border/50 last:border-b-0"
                >
                  <button
                    type="button"
                    className="flex h-9 w-[calc(100%-2.25rem)] min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={`View ${attachment.name}`}
                    data-attachment-view={attachment.id}
                    onClick={() => viewArtifact(attachment)}
                  >
                    {attachment.kind === "image" ? (
                      <ImageIcon
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : (
                      <FileText
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate" title={attachment.name}>
                      {attachment.name}
                    </span>
                  </button>
                  <details>
                    <summary
                      aria-label={`Actions for ${attachment.name}`}
                      title={`Actions for ${attachment.name}`}
                      className="absolute right-0 top-1 flex size-8 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </summary>
                    <div className="pb-2">
                      <div className="flex flex-wrap items-center gap-1 px-2">
                        <Input
                          value={targetPath}
                          onChange={(event) =>
                            setTargetPaths((current) => ({
                              ...current,
                              [attachment.id]: event.target.value,
                            }))
                          }
                          className="h-7 w-24 rounded-md text-xs sm:w-40"
                          aria-label={`Destination for ${attachment.name}`}
                          disabled={!worktreePath}
                        />
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              disabled={!taskId || !!isTaskAttachment || promoteMutation.isPending}
                              onClick={() => {
                                if (!taskId) return
                                promoteMutation.mutate({ id: attachment.id, taskId })
                              }}
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Add to task</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="icon"
                              variant="ghost"
                              className={cn("h-7 w-7", !worktreePath && "opacity-50")}
                              disabled={!worktreePath || writeMutation.isPending}
                              onClick={() => {
                                if (!worktreePath) return
                                writeMutation.mutate({
                                  id: attachment.id,
                                  worktreePath,
                                  targetRelativePath: targetPath || attachment.name,
                                  overwrite: false,
                                })
                              }}
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Write to worktree</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              size="icon"
                              variant="ghost"
                              className={cn("h-7 w-7", !worktreePath && "opacity-50")}
                              disabled={!worktreePath || writeMutation.isPending}
                              onClick={() => {
                                if (!worktreePath) return
                                const ok = window.confirm(
                                  `Overwrite ${targetPath || attachment.name}?`,
                                )
                                if (!ok) return
                                writeMutation.mutate({
                                  id: attachment.id,
                                  worktreePath,
                                  targetRelativePath: targetPath || attachment.name,
                                  overwrite: true,
                                })
                              }}
                            >
                              <Upload className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Overwrite in worktree</TooltipContent>
                        </Tooltip>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 shrink-0"
                          aria-label={`Permanently delete saved ${attachment.name}`}
                          onClick={(event) => {
                            deleteTriggerRef.current = event.currentTarget
                            deletedIdRef.current = null
                            deleteMutation.reset()
                            setDeleteTarget({
                              id: attachment.id,
                              chatId: attachment.chatId,
                              name: attachment.name,
                              taskId: attachment.taskId,
                            })
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </details>
                </li>
              )
            })}
          </ul>
        )}
        {matching && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            Checking sent attachments…
          </p>
        )}
        {!!unmatched.length && !savedFiles.isLoading && (
          <section aria-label="Sent attachments">
            <h3 className="px-1 pb-1 text-xs font-medium text-muted-foreground">
              From sent messages
            </h3>
            <ul>
              {unmatched.map((file) => (
                <li key={file.key} className="border-b border-border/50 last:border-b-0">
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={`View sent ${file.name}`}
                    onClick={() => {
                      setBrokenSentPreview(false)
                      setSentPreview(file)
                    }}
                  >
                    {file.image ? (
                      <ImageIcon
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : (
                      <FileText
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate" title={file.name}>
                      {file.name}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {taskId && taskArtifacts.length > 0 && (
          <div className="mt-2 border-t border-border/60 pt-2">
            <div className="flex items-center gap-2 px-1 pb-1.5 text-xs font-medium text-muted-foreground">
              <FolderInput className="h-3.5 w-3.5" />
              <span>Task artifacts</span>
            </div>
            <div className="space-y-1">
              {taskArtifacts.map((artifact) => (
                <div
                  key={artifact.id}
                  className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/20 px-2 py-1"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate text-xs text-foreground">{artifact.name}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                    {formatKind(artifact.kind)}
                  </span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 shrink-0"
                        aria-label={`View ${artifact.name}`}
                        onClick={() => viewArtifact(artifact)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>View artifact</TooltipContent>
                  </Tooltip>
                </div>
              ))}
            </div>
          </div>
        )}
        {taskId && taskVisuals.length > 0 && (
          <div className="mt-2 border-t border-border/60 pt-2">
            <div className="flex items-center gap-2 px-1 pb-1.5 text-xs font-medium text-muted-foreground">
              <Eye className="h-3.5 w-3.5" />
              <span>Task visual context</span>
            </div>
            <div className="space-y-1">
              {taskVisuals.map((artifact) => (
                <button
                  key={artifact.id}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md border border-border/50 bg-muted/20 px-2 py-1 text-left"
                  onClick={() => setVisualPreviewId(artifact.id)}
                  disabled={artifact.integrityState !== "ok"}
                >
                  <Eye className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate font-mono text-xs">{artifact.id}</span>
                  <span className="ml-auto text-[11px] text-muted-foreground">
                    {artifact.integrityState}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && !deleteMutation.isPending && setDeleteTarget(null)}
      >
        <AlertDialogContent
          ref={deleteDialogRef}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const active = document.activeElement
            if (active && active !== document.body && !deleteDialogRef.current?.contains(active))
              return
            if (!deletedIdRef.current && deleteTriggerRef.current?.isConnected) {
              deleteTriggerRef.current.focus()
              return
            }
            const next = Array.from(
              panelRef.current?.querySelectorAll<HTMLButtonElement>(
                "button[data-attachment-view]",
              ) ?? [],
            ).find((button) => button.dataset.attachmentView !== deletedIdRef.current)
            if (next) next.focus()
            else closeRef.current?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the saved copy from Chat files
              {deleteTarget?.taskId ? " and its shared task artifacts" : ""}. Sent messages, draft
              copies, and files written elsewhere remain available.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteMutation.error && (
            <p role="alert" className="text-sm text-destructive">
              {deleteMutation.error.message}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (deleteTarget)
                  deleteMutation.mutate({ id: deleteTarget.id, chatId: deleteTarget.chatId })
              }}
            >
              {deleteMutation.isPending ? "Deleting…" : "Permanently delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog
        open={!!previewAttachment}
        onOpenChange={(open) => !open && setPreviewAttachment(null)}
      >
        <DialogContent className="max-h-[80vh] max-w-2xl overflow-hidden">
          <DialogHeader>
            <DialogTitle>{previewAttachment?.name ?? "Attachment"}</DialogTitle>
          </DialogHeader>
          {preview.error ? (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{preview.error.message}</p>
              <Button variant="outline" onClick={() => void preview.refetch()}>
                Retry
              </Button>
            </div>
          ) : preview.data?.kind === "text" ? (
            <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3 text-xs">
              {preview.data.content}
            </pre>
          ) : preview.data?.kind === "image" ? (
            <img
              src={preview.data.dataUrl}
              alt={previewAttachment?.name ?? "Attachment"}
              className="max-h-[65vh] w-full object-contain"
            />
          ) : preview.data?.kind === "unsupported" ? (
            <p className="text-sm text-muted-foreground">
              Preview is not available for this file type.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Loading preview…</p>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(visualPreviewId)}
        onOpenChange={(open) => !open && setVisualPreviewId(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-auto">
          <DialogHeader>
            <DialogTitle>Task visual context</DialogTitle>
          </DialogHeader>
          {visualPreview.data ? (
            <img
              src={visualPreview.data.dataUrl}
              alt="Verified task visual artifact"
              className="max-h-[70vh] w-full rounded-md border bg-black object-contain"
            />
          ) : visualPreview.error ? (
            <p role="alert" className="text-sm text-destructive">
              {visualPreview.error.message}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Verifying artifact…</p>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!sentPreview} onOpenChange={(open) => !open && setSentPreview(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="break-all">{sentPreview?.name}</DialogTitle>
          </DialogHeader>
          {sentPreview && !brokenSentPreview && sentImagePreview(sentPreview) ? (
            <img
              src={sentImagePreview(sentPreview)}
              alt={sentPreview.name}
              className="max-h-[65vh] w-full object-contain"
              onError={() => setBrokenSentPreview(true)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              The sent message still lists this attachment. Its preview is unavailable.
            </p>
          )}
        </DialogContent>
      </Dialog>
    </aside>
  )
}
