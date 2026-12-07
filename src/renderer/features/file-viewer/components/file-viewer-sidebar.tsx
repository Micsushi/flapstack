import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import Editor, { type Monaco } from "@monaco-editor/react"
import type { editor } from "monaco-editor"
import { diffLines } from "diff"
import { useAtom } from "jotai"
import { useAtomValue } from "jotai"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import {
  Loader2,
  AlertCircle,
  FileWarning,
  FolderOpen,
  MoreHorizontal,
  WrapText,
  Map,
  Check,
  X,
} from "lucide-react"
import { getFileIconByExtension } from "../../agents/mentions/agents-file-mention"
import {
  IconCloseSidebarRight,
  IconSidePeek,
  IconCenterPeek,
  IconFullPage,
  IconLineNumbers,
} from "@/components/ui/icons"
import { Kbd } from "@/components/ui/kbd"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { ViewerErrorBoundary } from "@/components/ui/error-boundary"
import { trpc, trpcClient } from "@/lib/trpc"
import { recordAppAction } from "@/lib/app-action-history"
import { isAbsolutePath, toRootedFileTarget } from "@/lib/file-target"
import type { WorkspaceEditScope } from "../../../../shared/workspace-edits"
import { useWorkspaceDraft } from "../hooks/use-workspace-draft"
import type { WorkspaceDraftSessionState } from "../workspace-draft-session"
import { useFileChangeRefresh } from "../hooks/use-file-change-refresh"
import { useBetaFeatures } from "../../settings/use-beta-features"
import { preferredEditorAtom } from "@/lib/atoms"
import { useResolvedHotkeyDisplay } from "@/lib/hotkeys"
import { APP_META } from "../../../../shared/external-apps"
import { CopyButton } from "../../agents/ui/message-action-buttons"
import { EDITOR_ICONS } from "@/lib/editor-icons"
import {
  fileViewerWordWrapAtom,
  fileViewerMinimapAtom,
  fileViewerLineNumbersAtom,
  fileViewerDisplayModeAtom,
  type FileViewerDisplayMode,
} from "../../agents/atoms"
import { useFileContent, getErrorMessage } from "../hooks/use-file-content"
import { getMonacoLanguage, getFileViewerType } from "../utils/language-map"
import { getFileName } from "../utils/file-utils"
import { defaultEditorOptions, getMonacoTheme, registerMonacoTheme } from "./monaco-config"
import { useVSCodeTheme } from "@/lib/themes"
import { ImageViewer } from "./image-viewer"
import { MarkdownViewer } from "./markdown-viewer"
import { createMixedMarkdownProjection, mixedMarkdownEol } from "./mixed-markdown-source"
import { HtmlViewer } from "./html-viewer"
import { NotebookPreview, NotebookViewer } from "./notebook-viewer"
import { PdfViewer } from "./pdf-viewer"
import { DraftRecovery, RecoverySaveAs } from "./draft-recovery"

interface FileViewerSidebarProps {
  filePath: string
  projectPath: string
  onClose: () => void
  workspaceScope?: WorkspaceEditScope
}

const gitStatusText = {
  clean: "Clean",
  ignored: "Ignored",
  untracked: "Untracked",
  unmerged: "Merge conflict",
  staged: "Staged",
  unstaged: "Unstaged",
  "staged-and-unstaged": "Staged and unstaged",
  unavailable: "Status unavailable",
}

const previewNames = { markdown: "Markdown", html: "HTML", notebook: "Notebook" } as const
type PreviewKind = keyof typeof previewNames

function FileIcon({ filePath }: { filePath: string }) {
  const Icon = getFileIconByExtension(filePath)
  return Icon ? <Icon className="h-3.5 w-3.5" /> : null
}

const FILE_VIEWER_MODES = [
  { value: "side-peek" as const, label: "Sidebar", Icon: IconSidePeek },
  { value: "center-peek" as const, label: "Dialog", Icon: IconCenterPeek },
  { value: "full-page" as const, label: "Fullscreen", Icon: IconFullPage },
]

function FileViewerModeSwitcher({
  mode,
  onModeChange,
}: {
  mode: FileViewerDisplayMode
  onModeChange: (mode: FileViewerDisplayMode) => void
}) {
  const currentMode = FILE_VIEWER_MODES.find((m) => m.value === mode) ?? FILE_VIEWER_MODES[0]
  const CurrentIcon = currentMode.Icon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
          aria-label="Change file viewer layout"
        >
          <CurrentIcon className="size-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[140px]">
        {FILE_VIEWER_MODES.map(({ value, label, Icon }) => (
          <DropdownMenuItem
            key={value}
            onClick={() => onModeChange(value)}
            className="flex items-center gap-2"
          >
            <Icon className="size-4 text-muted-foreground" />
            <span className="flex-1">{label}</span>
            {mode === value && <Check className="size-4 text-muted-foreground ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LoadingSpinner() {
  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-muted-foreground">
        <Loader2 className="h-8 w-8 animate-spin" />
        <span className="text-sm">Loading file...</span>
      </div>
    </div>
  )
}

function ErrorDisplay({ error }: { error: string }) {
  return (
    <div className="flex-1 flex items-center justify-center p-4">
      <div className="flex flex-col items-center gap-3 text-center max-w-[300px]">
        <AlertCircle className="h-10 w-10 text-muted-foreground" />
        <p className="font-medium text-foreground">{error}</p>
      </div>
    </div>
  )
}

function RevealPreviewFile({ filePath, projectPath }: { filePath: string; projectPath: string }) {
  const target = toRootedFileTarget(projectPath, filePath)
  const pending = useRef(false)
  const { isPending, mutate, reset } = trpc.files.revealFileInFolder.useMutation()
  useLayoutEffect(() => {
    pending.current = false
    reset()
  }, [filePath, projectPath, reset])
  if (!target) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-7 shrink-0 p-0"
          aria-label="Show file in folder"
          aria-disabled={isPending}
          onClick={() => {
            if (pending.current) return
            pending.current = true
            mutate(target, {
              onError: () => toast.error("Couldn’t show this file in its folder."),
              onSettled: () => {
                pending.current = false
              },
            })
          }}
        >
          <FolderOpen className="size-4" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Show file in folder</TooltipContent>
    </Tooltip>
  )
}

function ReadOnlyFileViewer({
  filePath,
  projectPath,
  onClose,
  actions,
  children,
}: {
  filePath: string
  onClose: () => void
  actions?: ReactNode
  projectPath: string
  children?: ReactNode
}) {
  const fileName = getFileName(filePath)
  const [displayMode, setDisplayMode] = useAtom(fileViewerDisplayModeAtom)

  return (
    <div className="beta-surface flex flex-col h-full bg-background">
      <div className="flex items-center justify-between px-2 h-10 border-b border-border/50 bg-background flex-shrink-0">
        <div className="flex items-center gap-1 min-w-0 flex-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
            onClick={onClose}
            aria-label="Close file viewer"
          >
            {displayMode === "side-peek" ? (
              <IconCloseSidebarRight className="size-4 text-muted-foreground" />
            ) : (
              <X className="size-4 text-muted-foreground" />
            )}
          </Button>
          <FileViewerModeSwitcher mode={displayMode} onModeChange={setDisplayMode} />
          <div className="flex items-center gap-2 min-w-0 flex-1 ml-1">
            <FileIcon filePath={filePath} />
            <span className="text-sm font-medium truncate" title={filePath}>
              {fileName}
            </span>
          </div>
        </div>
        <RevealPreviewFile filePath={filePath} projectPath={projectPath} />
        {actions}
      </div>
      {children ?? (
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="flex flex-col items-center gap-3 text-center max-w-[300px]">
            <FileWarning className="h-10 w-10 text-muted-foreground" />
            <p className="font-medium text-foreground">Cannot view this file</p>
          </div>
        </div>
      )}
    </div>
  )
}

function CodeViewerHeader({
  fileName,
  filePath,
  onClose,
  content,
  previewView,
}: {
  fileName: string
  filePath: string
  onClose: () => void
  content?: string | null
  previewView?: { kind: (typeof previewNames)[PreviewKind]; rendered: boolean; toggle: () => void }
}) {
  const [wordWrap, setWordWrap] = useAtom(fileViewerWordWrapAtom)
  const [minimap, setMinimap] = useAtom(fileViewerMinimapAtom)
  const [lineNumbers, setLineNumbers] = useAtom(fileViewerLineNumbersAtom)
  const [displayMode, setDisplayMode] = useAtom(fileViewerDisplayModeAtom)
  const preferredEditor = useAtomValue(preferredEditorAtom)
  const editorMeta = APP_META[preferredEditor]
  const openInAppMutation = trpc.external.openInApp.useMutation()
  const openInEditorHotkey = useResolvedHotkeyDisplay("open-file-in-editor")

  const handleOpenInEditor = useCallback(() => {
    const absolutePath = isAbsolutePath(filePath) ? filePath : undefined
    if (absolutePath) {
      openInAppMutation.mutate({ path: absolutePath, app: preferredEditor })
    }
  }, [filePath, preferredEditor, openInAppMutation])

  return (
    <div className="@container flex items-center justify-between px-2 h-10 border-b border-border/50 bg-background flex-shrink-0">
      <div className="flex items-center gap-1 min-w-0 flex-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
          onClick={onClose}
          aria-label="Close file viewer"
        >
          {displayMode === "side-peek" ? (
            <IconCloseSidebarRight className="size-4 text-muted-foreground" />
          ) : (
            <X className="size-4 text-muted-foreground" />
          )}
        </Button>
        <FileViewerModeSwitcher mode={displayMode} onModeChange={setDisplayMode} />
        <div className="flex items-center gap-2 min-w-0 flex-1 ml-1">
          <FileIcon filePath={filePath} />
          <span className="text-sm font-medium truncate" title={filePath}>
            {fileName}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <Tooltip delayDuration={500}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={handleOpenInEditor}
              aria-label={`Open in ${editorMeta.label}`}
              className="gap-1.5 text-xs text-muted-foreground px-1.5"
            >
              <span className="hidden @[400px]:inline">Open in</span>
              {EDITOR_ICONS[preferredEditor] && (
                <img
                  src={EDITOR_ICONS[preferredEditor]}
                  alt=""
                  className="h-3.5 w-3.5 flex-shrink-0"
                />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" showArrow={false}>
            Open in {editorMeta.label}
            {openInEditorHotkey && (
              <Kbd className="normal-case font-sans">{openInEditorHotkey}</Kbd>
            )}
          </TooltipContent>
        </Tooltip>

        {content && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div>
                <CopyButton text={content} />
              </div>
            </TooltipTrigger>
            <TooltipContent side="bottom" showArrow={false}>
              Copy file content
            </TooltipContent>
          </Tooltip>
        )}
        {previewView && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={previewView.toggle}
            aria-label={
              previewView.rendered
                ? `Show ${previewView.kind} source`
                : `Show rendered ${previewView.kind}`
            }
          >
            {previewView.rendered ? "Source" : "Preview"}
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="File viewer options"
              className="h-6 w-6 p-0 hover:bg-foreground/10 text-muted-foreground hover:text-foreground"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuCheckboxItem
              checked={wordWrap}
              onCheckedChange={() => setWordWrap(!wordWrap)}
            >
              <WrapText className="mr-2 h-3.5 w-3.5" />
              Word Wrap
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={minimap}
              onCheckedChange={() => setMinimap(!minimap)}
            >
              <Map className="mr-2 h-3.5 w-3.5" />
              Minimap
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={lineNumbers}
              onCheckedChange={() => setLineNumbers(!lineNumbers)}
            >
              <IconLineNumbers className="mr-2 h-3.5 w-3.5" />
              Line Numbers
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

export function FileViewerSidebar({
  filePath,
  projectPath,
  onClose,
  workspaceScope,
}: FileViewerSidebarProps) {
  const viewerType = getFileViewerType(filePath)

  switch (viewerType) {
    case "image":
      return (
        <ViewerErrorBoundary viewerType="image" onReset={onClose}>
          <ImageViewer filePath={filePath} projectPath={projectPath} onClose={onClose} />
        </ViewerErrorBoundary>
      )
    case "notebook":
      return (
        <ViewerErrorBoundary viewerType="file" onReset={onClose}>
          <NotebookFileViewer
            key={JSON.stringify([
              projectPath,
              filePath,
              workspaceScope?.projectId,
              workspaceScope?.chatId,
            ])}
            filePath={filePath}
            projectPath={projectPath}
            onClose={onClose}
            workspaceScope={workspaceScope}
          />
        </ViewerErrorBoundary>
      )
    case "pdf":
      return (
        <ViewerErrorBoundary viewerType="file" onReset={onClose}>
          <ReadOnlyFileViewer filePath={filePath} projectPath={projectPath} onClose={onClose}>
            <PdfViewer
              key={JSON.stringify([projectPath, filePath])}
              filePath={filePath}
              projectPath={projectPath}
            />
          </ReadOnlyFileViewer>
        </ViewerErrorBoundary>
      )
    case "unsupported":
      return (
        <UnsupportedFileViewer
          key={JSON.stringify([projectPath, filePath])}
          filePath={filePath}
          projectPath={projectPath}
          onClose={onClose}
        />
      )
    default:
      return (
        <ViewerErrorBoundary viewerType="file" onReset={onClose}>
          <CodeViewer
            key={viewerType}
            filePath={filePath}
            projectPath={projectPath}
            onClose={onClose}
            workspaceScope={workspaceScope}
            previewKind={
              viewerType === "markdown" || viewerType === "html" ? viewerType : undefined
            }
          />
        </ViewerErrorBoundary>
      )
  }
}

function UnsupportedFileViewer({ filePath, projectPath, onClose }: FileViewerSidebarProps) {
  const target = toRootedFileTarget(projectPath, filePath)
  const pending = useRef(false)
  const [view, setView] = useState<
    "loading" | "unavailable" | { hex: string; truncated: boolean }
  >()
  const sample = typeof view === "object" ? view : undefined
  const readBytes = async () => {
    if (!target || pending.current) return
    if (sample) {
      setView(undefined)
      return
    }
    pending.current = true
    setView("loading")
    try {
      setView(await trpcClient.files.readFileBytePreview.query(target))
    } finally {
      pending.current = false
    }
  }

  const status =
    view === "loading"
      ? "Reading file bytes…"
      : view === "unavailable"
        ? "Couldn’t read file bytes."
        : sample?.truncated
          ? "Showing the first 4 KiB."
          : sample?.hex
            ? `Showing all ${sample.hex.length / 2} bytes.`
            : "File is empty."
  const rows = sample?.hex.match(/.{1,32}/g)

  return (
    <ReadOnlyFileViewer
      filePath={filePath}
      projectPath={projectPath}
      onClose={onClose}
      actions={
        target && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-disabled={view === "loading"}
            aria-expanded={!!view}
            onClick={() => {
              readBytes().catch(() => setView("unavailable"))
            }}
          >
            {sample ? "Hide bytes" : "View bytes"}
          </Button>
        )
      }
    >
      {view && (
        <section aria-label="File bytes" className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <p role="status" className="text-sm text-muted-foreground">
            {status}
          </p>
          {rows && (
            <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs">
              {rows.map((row) => row.replace(/(..)(?=.)/g, "$1 ")).join("\n")}
            </pre>
          )}
        </section>
      )}
    </ReadOnlyFileViewer>
  )
}

function NotebookFileViewer(props: FileViewerSidebarProps) {
  const [sourceOpened, setSourceOpened] = useState(false)
  if (sourceOpened) return <CodeViewer {...props} previewKind="notebook" />
  return (
    <ReadOnlyFileViewer
      filePath={props.filePath}
      projectPath={props.projectPath}
      onClose={props.onClose}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={() => setSourceOpened(true)}>
          Source
        </Button>
      }
    >
      <NotebookViewer filePath={props.filePath} projectPath={props.projectPath} />
    </ReadOnlyFileViewer>
  )
}

function EditorContextMenu({
  position,
  onClose,
  onEditorAction,
  onCopy,
  onFind,
  onAddToContext,
  hasSelection,
}: {
  position: { x: number; y: number }
  onClose: () => void
  onEditorAction: (actionId: string) => void
  onCopy: () => void
  onFind: () => void
  onAddToContext: () => void
  hasSelection: boolean
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("mousedown", handleClickOutside)
    window.addEventListener("keydown", handleEsc, true)
    return () => {
      window.removeEventListener("mousedown", handleClickOutside)
      window.removeEventListener("keydown", handleEsc, true)
    }
  }, [onClose])

  const [adjustedPos, setAdjustedPos] = useState(position)
  useEffect(() => {
    if (!menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const x =
      position.x + rect.width > window.innerWidth ? window.innerWidth - rect.width - 4 : position.x
    const y =
      position.y + rect.height > window.innerHeight
        ? window.innerHeight - rect.height - 4
        : position.y
    setAdjustedPos({ x, y })
  }, [position])

  const itemClass =
    "flex items-center gap-1.5 min-h-[32px] py-[5px] px-1.5 mx-1 rounded-md text-sm cursor-default select-none outline-none transition-colors dark:hover:bg-neutral-800 hover:bg-accent hover:text-foreground"
  const disabledItemClass =
    "flex items-center gap-1.5 min-h-[32px] py-[5px] px-1.5 mx-1 rounded-md text-sm cursor-default select-none outline-none opacity-50 pointer-events-none"
  const shortcutClass = "ml-auto text-xs tracking-widest text-muted-foreground/60"
  const separatorClass = "my-1 h-px bg-border mx-1"

  const handleAction = (fn: () => void) => {
    fn()
    onClose()
  }

  const handleEditorAction = (actionId: string) => {
    onEditorAction(actionId)
    onClose()
  }

  return (
    <div
      ref={menuRef}
      className="fixed z-50 min-w-[200px] py-1 rounded-[10px] border border-border bg-popover text-sm text-popover-foreground shadow-lg dark animate-in fade-in-0 zoom-in-95 duration-100"
      style={{ left: adjustedPos.x, top: adjustedPos.y }}
    >
      <div
        className={itemClass}
        onClick={() => handleEditorAction("editor.action.revealDefinition")}
      >
        Go to Definition
        <span className={shortcutClass}>⌘F12</span>
      </div>
      <div className={itemClass} onClick={() => handleEditorAction("editor.action.goToReferences")}>
        Go to References
        <span className={shortcutClass}>⇧F12</span>
      </div>
      <div className={itemClass} onClick={() => handleEditorAction("editor.action.goToSymbol")}>
        Go to Symbol...
        <span className={shortcutClass}>⇧⌘O</span>
      </div>
      <div className={separatorClass} />
      <div className={itemClass} onClick={() => handleAction(onFind)}>
        Find
        <span className={shortcutClass}>⌘F</span>
      </div>
      <div className={separatorClass} />
      <div
        className={hasSelection ? itemClass : disabledItemClass}
        onClick={hasSelection ? () => handleAction(onAddToContext) : undefined}
      >
        Add to Context
      </div>
      <div className={separatorClass} />
      <div className={itemClass} onClick={() => handleAction(onCopy)}>
        Copy
        <span className={shortcutClass}>⌘C</span>
      </div>
      <div className={separatorClass} />
      <div className={itemClass} onClick={() => handleEditorAction("editor.action.quickCommand")}>
        Command Palette
        <span className={shortcutClass}>F1</span>
      </div>
    </div>
  )
}

function CodeViewer({
  filePath,
  projectPath,
  onClose,
  workspaceScope,
  previewKind,
}: {
  filePath: string
  projectPath: string
  onClose: () => void
  workspaceScope?: WorkspaceEditScope
  previewKind?: PreviewKind
}) {
  const fileName = getFileName(filePath)
  const language = getMonacoLanguage(filePath)
  const { resolvedTheme } = useTheme()
  const { currentTheme } = useVSCodeTheme()
  const fallbackTheme = getMonacoTheme(resolvedTheme || "dark")

  const [wordWrap] = useAtom(fileViewerWordWrapAtom)
  const [minimap] = useAtom(fileViewerMinimapAtom)
  const [lineNumbers] = useAtom(fileViewerLineNumbersAtom)

  const preferredEditor = useAtomValue(preferredEditorAtom)
  const openInAppMutation = trpc.external.openInApp.useMutation()

  const monacoRef = useRef<Monaco | null>(null)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
  } | null>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const [showPreview, setShowPreview] = useState(previewKind === "markdown")
  const [openedSource, setOpenedSource] = useState(previewKind !== "markdown")
  const restoringInput = useRef(false)
  const [reviewDisk, setReviewDisk] = useState<
    { disk: WorkspaceDraftSessionState["disk"] } | undefined
  >()
  const editFocus = useRef<HTMLElement | null>(null)
  const [savedCopy, setSavedCopy] = useState<{
    draftId: string
    content: string
    relativePath: string
  } | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const editingEnabled = useBetaFeatures().workspaceEditing
  const fileTarget = useMemo(
    () => toRootedFileTarget(projectPath, filePath),
    [projectPath, filePath],
  )
  const binding = useWorkspaceDraft(
    editingEnabled && workspaceScope && fileTarget ? { ...workspaceScope, ...fileTarget } : null,
  )
  const activeSession = useRef(binding.session)
  activeSession.current = binding.session
  const { ownsEditor, session } = binding
  const editorPhase = binding.state.phase
  const editable = binding.owned && binding.state.phase === "ready"
  const gitStatus = trpc.workspaceEditing.gitStatus.useQuery(
    {
      projectId: workspaceScope?.projectId ?? "",
      chatId: workspaceScope?.chatId ?? "",
      relativePath: fileTarget?.relativePath ?? "",
    },
    {
      enabled: editingEnabled && !!workspaceScope && !!fileTarget,
      refetchInterval: 3000,
    },
  )
  useFileChangeRefresh(editingEnabled && workspaceScope ? fileTarget : null, () =>
    Promise.all([binding.session?.refreshDisk(), gitStatus.refetch()]),
  )
  const reviewedDisk = reviewDisk?.disk
  const reviewChanged = !!reviewDisk && reviewedDisk?.sha256 !== binding.state.disk?.sha256
  const comparison = useMemo(
    () =>
      reviewedDisk &&
      diffLines(reviewedDisk.content, binding.state.content, {
        timeout: 20,
        maxEditLength: 2000,
      }),
    [reviewedDisk, binding.state.content],
  )
  const close = useCallback(async () => {
    if (ownsEditor() && session && editorPhase === "ready" && !(await session.flush())) {
      const current = session.getSnapshot()
      if (
        !savedCopy ||
        !workspaceScope ||
        savedCopy.draftId !== current.draft?.id ||
        savedCopy.content !== current.content
      )
        return
      try {
        const copy = await trpcClient.workspaceEditing.read.query({
          ...workspaceScope,
          relativePath: savedCopy.relativePath,
        })
        if (
          copy.content !== savedCopy.content ||
          session.getSnapshot().content !== savedCopy.content
        )
          throw new Error("The saved copy or local text changed. Save another copy before closing.")
        if (!(await session.releaseLeasePreservingText())) return
        if (session.getSnapshot().content !== savedCopy.content)
          throw new Error("Local text changed while closing. Save another copy before closing.")
      } catch (error) {
        setCopyError(
          error instanceof Error
            ? error.message
            : "The saved copy could not be verified. Your local text is preserved.",
        )
        return
      }
    }
    if (activeSession.current === session) onClose()
  }, [ownsEditor, session, editorPhase, workspaceScope, savedCopy, onClose])
  const requestClose = useCallback(() => {
    void close().catch(() => toast.error("Could not close the file viewer. Try again."))
  }, [close])
  const saveDraft = (reviewedDiskSha256?: string, origin?: HTMLButtonElement) => {
    const session = binding.session
    if (!session || !binding.ownsEditor()) return
    void session
      .save("save", reviewedDiskSha256)
      .then((saved) => {
        if (!saved) return
        if (reviewedDiskSha256 && session === activeSession.current) {
          setReviewDisk((current) =>
            current?.disk?.sha256 === reviewedDiskSha256 ? undefined : current,
          )
          if (
            origin &&
            (document.activeElement === origin ||
              (document.activeElement === document.body &&
                (origin.disabled || !origin.isConnected)))
          )
            editorRef.current?.focus()
        }
        return gitStatus.refetch()
      })
      .catch(() => toast.error("Could not save the file. Your draft is still open."))
  }
  const refreshReview = () => {
    const session = binding.session
    if (!session) return
    void session
      .refreshDisk()
      .then(() => {
        if (session === activeSession.current) setReviewDisk({ disk: session.getSnapshot().disk })
      })
      .catch(() => toast.error("Could not review the saved file."))
  }
  useEffect(() => {
    setReviewDisk(undefined)
    editFocus.current = null
  }, [filePath, projectPath, workspaceScope?.chatId])

  useEffect(() => {
    const handler = () => {
      const absolutePath = isAbsolutePath(filePath) ? filePath : undefined
      if (absolutePath) {
        openInAppMutation.mutate({ path: absolutePath, app: preferredEditor })
      }
    }
    window.addEventListener("open-file-in-editor", handler)
    return () => window.removeEventListener("open-file-in-editor", handler)
  }, [filePath, preferredEditor, openInAppMutation])

  const monacoTheme = useMemo(() => {
    if (currentTheme && monacoRef.current) {
      return registerMonacoTheme(monacoRef.current, currentTheme)
    }
    return fallbackTheme
  }, [currentTheme, fallbackTheme])

  useEffect(() => {
    if (currentTheme && monacoRef.current) {
      const themeName = registerMonacoTheme(monacoRef.current, currentTheme)
      monacoRef.current.editor.setTheme(themeName)
    }
  }, [currentTheme])

  const preview = useFileContent(projectPath, filePath)
  const content = binding.state.draft ? binding.state.content : preview.content
  const markdownBom = previewKind === "markdown" ? (/^\uFEFF+/.exec(content ?? "")?.[0] ?? "") : ""
  const [mixedSource, setMixedSource] = useState<{
    scope: string
    session: typeof session
    generation: number
    projection: ReturnType<typeof createMixedMarkdownProjection>
  } | null>(null)
  const sourceLeaseVersion = session?.getLeaseVersion()
  const sourceScope = JSON.stringify([
    projectPath,
    filePath,
    workspaceScope?.projectId,
    workspaceScope?.chatId,
    binding.state.draft?.id,
    sourceLeaseVersion,
  ])
  let activeMixed = mixedSource
  if (!editable || !openedSource || previewKind !== "markdown" || content === null) {
    if (mixedSource) setMixedSource(null)
    activeMixed = null
  } else if (
    mixedSource?.scope !== sourceScope ||
    mixedSource.session !== session ||
    mixedSource.projection.raw !== content
  ) {
    const eol = mixedMarkdownEol(content)
    activeMixed = eol
      ? {
          scope: sourceScope,
          session,
          generation: (mixedSource?.generation ?? 0) + 1,
          projection: createMixedMarkdownProjection(content, eol),
        }
      : null
    if (mixedSource !== activeMixed) setMixedSource(activeMixed)
  }
  const mixedProjection = activeMixed?.projection
  const sourceValue = mixedProjection?.value ?? content?.slice(markdownBom.length) ?? ""
  const isLoading = !binding.state.draft && preview.isLoading
  const error = binding.state.draft ? null : preview.error
  const togglePreview = () => {
    setContextMenu(null)
    if (showPreview) setOpenedSource(true)
    setShowPreview(!showPreview)
  }
  const linkLeaseVersion = session?.getLinkLeaseVersion()
  const linkRoot = editable && linkLeaseVersion != null ? fileTarget?.rootPath : undefined
  const linkKey = linkRoot
    ? JSON.stringify([
        linkRoot,
        fileTarget?.relativePath,
        workspaceScope?.projectId,
        workspaceScope?.chatId,
        binding.state.draft?.id,
        linkLeaseVersion,
      ])
    : undefined
  const getMarkdownFileLink = async (path: string) => {
    const target = fileTarget && toRootedFileTarget(fileTarget.rootPath, path)
    if (!target || !session || !ownsEditor()) throw new Error("Reopen the editable Markdown file")
    return session.fileLink(target.relativePath)
  }
  const changeMarkdownPreview = (before: string, after: string, requireConflictFree = false) => {
    if (!session || !ownsEditor()) return false
    const current = session.getSnapshot()
    if (
      current.content !== before ||
      (requireConflictFree &&
        (activeSession.current !== session ||
          session.getLinkLeaseVersion() !== linkLeaseVersion ||
          current.conflict))
    )
      return false
    if (!session.setContent(after)) return false
    const restore = async (expected: string, replacement: string) => {
      if (!ownsEditor()) throw new Error("Open this Markdown editor to reverse the preview edit.")
      const current = session.getSnapshot().content
      if (current !== expected && current !== replacement)
        throw new Error("The Markdown draft has newer edits. Those edits are preserved.")
      if (!session.setContent(replacement) || !(await session.flush()))
        throw new Error("Could not persist the restored Markdown draft. Retry the reversal.")
    }
    void session
      .flush()
      .then((persisted) => {
        if (persisted)
          recordAppAction({
            label: "Edit Markdown preview",
            undo: () => restore(after, before),
            redo: () => restore(before, after),
          })
      })
      .catch(() =>
        toast.error("Could not record the Markdown preview edit. Your draft is still open."),
      )
    return true
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (contextMenu) {
          setContextMenu(null)
          return
        }
        const findWidget = containerRef.current?.querySelector(".find-widget.visible")
        if (findWidget) return

        e.preventDefault()
        requestClose()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [requestClose, contextMenu])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const isInsideContainerRect = (x: number, y: number) => {
      const rect = container.getBoundingClientRect()
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    }

    const isMonacoUIElement = (target: HTMLElement) => {
      return !!target.closest?.(".editor-widget, .monaco-hover, .monaco-menu")
    }

    const handleContextMenu = (e: MouseEvent) => {
      if (isMonacoUIElement(e.target as HTMLElement)) return
      e.preventDefault()
      e.stopPropagation()
      setContextMenu({ x: e.clientX, y: e.clientY })
    }

    const handleWindowContextMenu = (e: MouseEvent) => {
      if (isMonacoUIElement(e.target as HTMLElement)) return
      const containsTarget = container.contains(e.target as Node)
      const insideRect = isInsideContainerRect(e.clientX, e.clientY)
      if (!containsTarget && insideRect) {
        e.preventDefault()
        e.stopPropagation()
        setContextMenu({ x: e.clientX, y: e.clientY })
      }
    }

    container.addEventListener("contextmenu", handleContextMenu)
    window.addEventListener("contextmenu", handleWindowContextMenu, true)
    return () => {
      container.removeEventListener("contextmenu", handleContextMenu)
      window.removeEventListener("contextmenu", handleWindowContextMenu, true)
    }
  }, [])

  const handleEditorMount = useCallback(
    (monacoEditor: editor.IStandaloneCodeEditor, monacoInstance: Monaco) => {
      editorRef.current = monacoEditor
      monacoRef.current = monacoInstance
      mixedProjection?.attach(monacoEditor.getModel())
      const origin = editFocus.current
      if (origin && editable) {
        editFocus.current = null
        if (
          document.activeElement === origin ||
          (!origin.isConnected && document.activeElement === document.body)
        )
          monacoEditor.focus()
      }

      if (currentTheme) {
        const themeName = registerMonacoTheme(monacoInstance, currentTheme)
        monacoInstance.editor.setTheme(themeName)
      }

      const editorContainer = monacoEditor.getDomNode()?.closest(".monaco-editor")
      if (editorContainer) {
        const obs = new MutationObserver(() => {
          const findWidget = editorContainer.querySelector(".find-widget")
          if (findWidget) {
            findWidget.querySelectorAll("[title]").forEach((el) => el.removeAttribute("title"))
          }
        })
        obs.observe(editorContainer, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["title", "class"],
        })
        monacoEditor.onDidDispose(() => obs.disconnect())
      }

      monacoEditor.onDidChangeCursorSelection(() => {
        const selection = monacoEditor.getSelection()
        const hasText = !!(
          selection &&
          !selection.isEmpty() &&
          monacoEditor.getModel()?.getValueInRange(selection)?.trim()
        )
        setHasSelection(hasText)
      })
    },
    [currentTheme, editable, mixedProjection],
  )

  const handleCopy = useCallback(() => {
    const ed = editorRef.current
    const selection = ed?.getSelection()
    const text =
      selection && !selection.isEmpty()
        ? (ed?.getModel()?.getValueInRange(selection) ?? "")
        : content || null
    if (text === null) return
    void navigator.clipboard
      .writeText(text)
      .catch(() => toast.error("Could not copy the file text."))
  }, [content])

  const handleFind = useCallback(() => {
    const ed = editorRef.current
    if (ed) {
      ed.focus()
      ed.trigger("contextmenu", "actions.find", null)
    }
  }, [])

  const handleAddToContext = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    const selection = ed.getSelection()
    if (!selection || selection.isEmpty()) return
    const text = ed.getModel()?.getValueInRange(selection)?.trim()
    if (!text) return

    window.dispatchEvent(
      new CustomEvent("file-viewer-add-to-context", {
        detail: {
          text,
          source: { type: "file-viewer", filePath },
        },
      }),
    )
  }, [filePath])

  const handleEditorAction = useCallback((actionId: string) => {
    const ed = editorRef.current
    if (ed) {
      ed.focus()
      ed.trigger("contextmenu", actionId, null)
    }
  }, [])

  const editorOptions = useMemo(
    () => ({
      ...defaultEditorOptions,
      readOnly: !editable,
      wordWrap: wordWrap ? ("on" as const) : ("off" as const),
      minimap: { enabled: minimap },
      lineNumbers: lineNumbers ? ("on" as const) : ("off" as const),
    }),
    [wordWrap, minimap, lineNumbers, editable],
  )

  if (isLoading) {
    return (
      <div className="beta-surface flex flex-col h-full bg-background">
        <CodeViewerHeader
          fileName={fileName}
          filePath={filePath}

          onClose={requestClose}
        />
        <LoadingSpinner />
      </div>
    )
  }

  if (error) {
    return (
      <div className="beta-surface flex flex-col h-full bg-background">
        <CodeViewerHeader
          fileName={fileName}
          filePath={filePath}

          onClose={requestClose}
        />
        <ErrorDisplay error={getErrorMessage(error)} />
        {binding.state.error && binding.session && (
          <div className="px-3 pb-3 space-y-2">
            <p role="alert" className="text-sm break-words text-destructive">
              {binding.state.error}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={binding.state.busy}
              onClick={() => void binding.session?.open()}
            >
              Retry editor
            </Button>
          </div>
        )}
        {editingEnabled && workspaceScope && fileTarget && (
          <DraftRecovery
            key={`${workspaceScope.projectId}:${workspaceScope.chatId}:${fileTarget.relativePath}`}
            scope={workspaceScope}
            relativePath={fileTarget.relativePath}
          />
        )}
      </div>
    )
  }

  return (
    <div className="beta-surface flex flex-col h-full bg-background">
      <style>{`
        /* Fix: Monaco hover tooltip overlaps find widget buttons causing flicker.
           Hide all Monaco hover tooltips in file viewer - we don't need type hovers in read-only mode. */
        .monaco-hover {
          display: none !important;
        }

        /* Restyle Monaco find widget to match app's search bar */
        .monaco-editor .find-widget {
          background: hsl(var(--popover)) !important;
          border: 1px solid hsl(var(--border)) !important;
          border-radius: 8px !important;
          box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1) !important;
          padding: 6px 8px !important;
          top: 16px !important;
          right: 12px !important;
          max-width: calc(100% - 24px) !important;
          min-width: 420px !important;
          width: auto !important;
          height: auto !important;
          overflow: visible !important;
          display: flex !important;
          align-items: center !important;
          gap: 4px !important;
        }

        /* Hide the replace toggle button (read-only editor) */
        .monaco-editor .find-widget .button.toggle {
          display: none !important;
        }

        /* Hide replace section entirely */
        .monaco-editor .find-widget .replace-part {
          display: none !important;
        }

        /* Hide the resize sash */
        .monaco-editor .find-widget .monaco-sash {
          display: none !important;
        }

        /* Find part - flex layout */
        .monaco-editor .find-widget .find-part {
          display: flex !important;
          align-items: center !important;
          gap: 2px !important;
          flex: 1 !important;
          margin: 0 !important;
        }

        /* Monaco findInput container - override absolute positioning of controls */
        .monaco-editor .find-widget .find-part > .monaco-findInput {
          flex: 1 !important;
          display: flex !important;
          align-items: center !important;
          position: relative !important;
        }
        .monaco-editor .find-widget .find-part > .monaco-findInput > .controls {
          position: static !important;
          top: auto !important;
          right: auto !important;
        }
        .monaco-editor .find-widget .find-part > .monaco-findInput > .monaco-scrollable-element {
          flex: 1 !important;
        }

        /* Input wrapper */
        .monaco-editor .find-widget .monaco-inputbox {
          background: transparent !important;
          border: none !important;
          border-radius: 6px !important;
          font-size: 13px !important;
          overflow: hidden !important;
          outline: none !important;
        }
        .monaco-editor .find-widget .monaco-inputbox.synthetic-focus {
          outline: none !important;
        }
        .monaco-editor .find-widget .monaco-inputbox .input {
          color: hsl(var(--foreground)) !important;
          background-color: transparent !important;
          font-size: 13px !important;
          padding: 4px 8px !important;
          border: none !important;
          line-height: normal !important;
          display: flex !important;
          align-items: center !important;
        }
        .monaco-editor .find-widget .monaco-inputbox .input::placeholder {
          color: hsl(var(--muted-foreground) / 0.6) !important;
        }

        /* Toggle buttons (Aa, ab, .*) */
        .monaco-editor .find-widget .controls {
          display: flex !important;
          align-items: center !important;
          gap: 1px !important;
        }
        .monaco-editor .find-widget .monaco-custom-toggle {
          border-radius: 4px !important;
          width: 24px !important;
          height: 24px !important;
          color: hsl(var(--muted-foreground)) !important;
          font: normal normal normal 16px/24px codicon !important;
          text-align: center !important;
        }
        .monaco-editor .find-widget .monaco-custom-toggle:hover {
          background: hsl(var(--muted)) !important;
          color: hsl(var(--foreground)) !important;
        }
        .monaco-editor .find-widget .monaco-custom-toggle[aria-checked="true"],
        .monaco-editor .find-widget .monaco-custom-toggle.checked {
          color: hsl(var(--foreground)) !important;
          background: hsl(var(--muted)) !important;
          border-color: transparent !important;
        }

        /* Find actions (count + nav buttons) */
        .monaco-editor .find-widget .find-actions {
          display: flex !important;
          align-items: center !important;
          gap: 1px !important;
        }

        /* Match count text */
        .monaco-editor .find-widget .matchesCount {
          color: hsl(var(--muted-foreground)) !important;
          font-size: 12px !important;
          min-width: auto !important;
          padding: 0 6px !important;
          line-height: 24px !important;
          display: flex !important;
          align-items: center !important;
        }

        /* Navigation & close buttons */
        .monaco-editor .find-widget .button {
          width: 24px !important;
          height: 24px !important;
          border-radius: 6px !important;
          color: hsl(var(--muted-foreground)) !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
        }
        .monaco-editor .find-widget .button:hover:not(.disabled) {
          background: hsl(var(--muted)) !important;
          color: hsl(var(--foreground)) !important;
        }
        .monaco-editor .find-widget .button:active:not(.disabled) {
          transform: scale(0.95);
        }
        .monaco-editor .find-widget .button.disabled {
          opacity: 0.4 !important;
          cursor: default !important;
        }

        /* Close button - sits as direct child of .find-widget */
        .monaco-editor .find-widget > .codicon-widget-close {
          position: static !important;
          flex-shrink: 0 !important;
        }

        /* Selection toggle in find actions - hide */
        .monaco-editor .find-widget .find-actions .codicon-find-selection {
          display: none !important;
        }
      `}</style>
      <CodeViewerHeader
        fileName={fileName}
        filePath={filePath}

        onClose={requestClose}
        content={content}
        previewView={
          previewKind
            ? {
                kind: previewNames[previewKind],
                rendered: showPreview,
                toggle: togglePreview,
              }
            : undefined
        }
      />
      {editingEnabled && workspaceScope && (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2 text-sm"
          aria-busy={binding.state.busy}
        >
          <span className="min-w-0 flex-1 text-muted-foreground">
            {!fileTarget
              ? "Read-only: file is outside this worktree."
              : binding.state.phase === "opening"
                ? "Opening editor…"
                : binding.state.phase !== "ready"
                  ? "Read-only"
                  : !binding.owned
                    ? binding.state.conflict
                      ? "Read-only · draft conflict"
                      : "Read-only view"
                    : binding.state.conflict
                      ? "Conflict · draft preserved"
                      : binding.session?.needsRetry()
                        ? "Draft needs retry"
                        : binding.state.interruptedSave
                          ? "Saving file…"
                          : binding.session?.hasUnpersistedText()
                            ? "Saving draft…"
                            : binding.state.disk?.content === binding.state.content
                              ? "Saved to file"
                              : "Draft saved locally"}
          </span>
          {fileTarget && (
            <span className="text-xs text-muted-foreground" aria-label="Git state">
              Git ·{" "}
              {gitStatus.isError
                ? gitStatusText.unavailable
                : gitStatus.data
                  ? gitStatusText[gitStatus.data]
                  : "Checking…"}
            </span>
          )}
          {binding.canRequestEdit && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              onClick={(event) => {
                editFocus.current = event.currentTarget
                binding.requestEdit()
              }}
            >
              Edit here
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={
              !editable ||
              binding.state.busy ||
              binding.state.conflict ||
              binding.session?.needsRetry() ||
              binding.state.disk?.content === binding.state.content
            }
            onClick={() => saveDraft()}
            title="Save file (Ctrl/Cmd+S)"
          >
            Save
          </Button>
          {binding.owned && binding.state.autosaveAllowed && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7" aria-label="File editing options">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem
                  checked={binding.state.autosave}
                  disabled={!editable}
                  onCheckedChange={(enabled) => binding.setAutosave(enabled)}
                >
                  Autosave new edits
                </DropdownMenuCheckboxItem>
                <div className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
                  Only new typing autosaves. Turning off or closing cancels pending saves; a save in
                  progress finishes.
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7"
            disabled={!binding.session || binding.state.busy}
            aria-expanded={!!reviewDisk}
            onClick={() => {
              if (reviewDisk) setReviewDisk(undefined)
              else refreshReview()
            }}
          >
            Review saved file
          </Button>
          {binding.owned && binding.state.error && binding.session && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={binding.state.busy}
              onClick={() => {
                const session = binding.session
                if (!session || !binding.ownsEditor()) return
                const retry = binding.state.phase === "ready" ? session.retry() : session.open()
                void retry.catch(() => toast.error("Could not recover the editor. Try again."))
              }}
            >
              {binding.state.interruptedSave ? "Retry save" : "Retry editor"}
            </Button>
          )}
          {binding.state.error && (
            <p role="alert" className="w-full break-words text-destructive">
              {binding.state.error}
            </p>
          )}
          {editable && binding.state.error && binding.session && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={binding.state.busy}
              onClick={() => {
                const session = binding.session
                if (!session || !binding.ownsEditor()) return
                void session.reopen().catch(() => toast.error("Could not reacquire the editor."))
              }}
              title="Request an editing lease again while keeping your local text"
            >
              Reacquire editor
            </Button>
          )}
        </div>
      )}
      {binding.owned && binding.state.error && binding.state.draft && workspaceScope && (
        <details className="max-h-[50%] shrink-0 overflow-auto border-b p-3 text-sm">
          <summary className="cursor-pointer">Save local text as a separate file</summary>
          <div className="pt-3">
            <RecoverySaveAs
              key={binding.state.draft.id}
              scope={workspaceScope}
              draft={{
                ...binding.state.draft,
                content: binding.state.content,
              }}
              onSavedCopy={(content, relativePath) => {
                setSavedCopy(
                  content === null
                    ? null
                    : {
                        draftId: binding.state.draft!.id,
                        content,
                        relativePath,
                      },
                )
                setCopyError(null)
              }}
            />
            {copyError && (
              <p role="alert" className="mt-2 break-words text-destructive">
                {copyError}
              </p>
            )}
          </div>
        </details>
      )}
      {reviewDisk && binding.session && (
        <section
          aria-label="Saved file and draft"
          className="max-h-[50%] shrink-0 overflow-auto border-b border-border/50 px-3 py-2"
        >
          <h3 className="mb-1 text-sm font-medium">Saved file and draft</h3>
          {reviewedDisk ? (
            <>
              {comparison?.some((change) => change.added || change.removed) ? (
                <pre
                  className="overflow-auto whitespace-pre-wrap break-words text-xs"
                  aria-label="Differences between the saved file and draft"
                >
                  {comparison.map((change, index) => (
                    <span
                      key={index}
                      className={
                        change.removed
                          ? "bg-destructive/10 text-foreground"
                          : change.added
                            ? "bg-green-500/10 text-foreground"
                            : undefined
                      }
                    >
                      {(change.added || change.removed) && (
                        <span className="font-semibold">
                          {change.removed ? "Saved file: " : "Draft: "}
                        </span>
                      )}
                      {change.value}
                    </span>
                  ))}
                </pre>
              ) : (
                <pre className="overflow-auto whitespace-pre-wrap break-words text-xs">
                  {reviewedDisk.content}
                </pre>
              )}
              {!comparison && (
                <p className="text-xs text-muted-foreground">
                  Comparison is too large. The saved file is shown above and your draft remains in
                  the editor.
                </p>
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Saved file unavailable. Your draft is preserved.
            </p>
          )}
          {reviewChanged && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <p role="status" className="text-muted-foreground">
                The saved file changed again.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={binding.state.busy}
                onClick={refreshReview}
              >
                Review latest saved file
              </Button>
            </div>
          )}
          {reviewedDisk &&
            (binding.state.conflict || binding.state.content !== reviewedDisk.content) && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                disabled={
                  !editable ||
                  reviewChanged ||
                  binding.state.busy ||
                  binding.session.needsRetry() ||
                  !!binding.state.draft?.pendingSave
                }
                onClick={(event) => {
                  const { session } = binding
                  if (!session || !binding.ownsEditor()) return
                  const button = event.currentTarget
                  const activeEditor = editorRef.current
                  void session
                    .discard(reviewedDisk.sha256)
                    .then((discarded) => {
                      if (
                        discarded &&
                        session === activeSession.current &&
                        activeEditor === editorRef.current &&
                        (document.activeElement === button ||
                          (!button.isConnected && document.activeElement === document.body))
                      )
                        activeEditor?.focus()
                    })
                    .catch(() => toast.error("Could not discard the draft. Try again."))
                }}
                title="Use this saved version without changing the file. Undo restores your draft."
              >
                Discard draft
              </Button>
            )}
          {binding.state.conflict && reviewedDisk && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <p className="min-w-0 flex-1 text-muted-foreground">
                Replace this disk version with your draft. Undo restores this version.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !editable ||
                  reviewChanged ||
                  binding.state.busy ||
                  binding.session.needsRetry() ||
                  !!binding.state.draft?.pendingSave
                }
                onClick={(event) => saveDraft(reviewedDisk.sha256, event.currentTarget)}
              >
                Replace reviewed version
              </Button>
            </div>
          )}
        </section>
      )}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 allow-text-selection"
        data-file-viewer-path={filePath}
        onKeyDown={(event) => {
          if (
            editable &&
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === "s"
          ) {
            event.preventDefault()
            event.stopPropagation()
            saveDraft()
          }
        }}
      >
        {showPreview && previewKind === "markdown" && (
          <MarkdownViewer
            key={JSON.stringify([
              projectPath,
              filePath,
              workspaceScope?.projectId,
              workspaceScope?.chatId,
            ])}
            linkRoot={linkRoot}
            linkKey={linkKey}
            getFileLink={getMarkdownFileLink}
            content={content ?? ""}
            editable={editable}
            onChange={changeMarkdownPreview}
          />
        )}
        {showPreview && previewKind === "html" && <HtmlViewer content={content ?? ""} />}
        {showPreview && previewKind === "notebook" && (
          <div className="flex h-full min-h-0">
            <NotebookPreview content={content} />
          </div>
        )}
        {openedSource && (
          <div className={showPreview ? "hidden" : "h-full"}>
            <Editor
              key={JSON.stringify([
                projectPath,
                filePath,
                workspaceScope?.projectId,
                workspaceScope?.chatId,
                editable,
                activeMixed?.generation,
              ])}
              height="100%"
              language={language}
              value={sourceValue}
              theme={monacoTheme}
              options={editorOptions}
              loading={<LoadingSpinner />}
              onMount={handleEditorMount}
              onChange={(value, event) => {
                const session = binding.session
                if (!editable || !session || !binding.ownsEditor() || restoringInput.current) return
                if (mixedProjection) {
                  if (
                    activeSession.current !== session ||
                    session.getLeaseVersion() !== sourceLeaseVersion
                  )
                    return
                  const model = editorRef.current?.getModel()
                  if (!model) return
                  const result = mixedProjection.apply(
                    session.getSnapshot().content,
                    model,
                    value ?? "",
                    event,
                  )
                  if (result.status === "waiting") return
                  if (result.status === "applied" && session.setContent(result.value)) return
                  restoringInput.current = true
                  try {
                    mixedProjection.reset(session.getSnapshot().content, model)
                    if (result.status === "stale")
                      toast.error(
                        "This Source edit could not preserve line endings. Your draft was kept.",
                      )
                  } finally {
                    restoringInput.current = false
                  }
                  return
                }
                const next = markdownBom + (value ?? "")
                if (next === binding.state.content) return
                if (!session.setContent(next)) {
                  restoringInput.current = true
                  try {
                    const ed = editorRef.current
                    const previous = session.getSnapshot().content
                    const previousSource =
                      previewKind === "markdown" ? previous.replace(/^\uFEFF+/, "") : previous
                    ed?.trigger("draft-validation", "undo", null)
                    const model = ed?.getModel()
                    if (ed && model && ed.getValue() !== previousSource) {
                      ed.executeEdits("draft-validation", [
                        {
                          range: model.getFullModelRange(),
                          text: previousSource,
                          forceMoveMarkers: true,
                        },
                      ])
                      ed.pushUndoStop()
                    }
                  } finally {
                    restoringInput.current = false
                  }
                }
              }}
            />
          </div>
        )}
      </div>
      {contextMenu && (
        <EditorContextMenu
          position={contextMenu}
          onClose={() => setContextMenu(null)}
          onEditorAction={handleEditorAction}
          onCopy={handleCopy}
          onFind={handleFind}
          onAddToContext={handleAddToContext}
          hasSelection={hasSelection}
        />
      )}
    </div>
  )
}
