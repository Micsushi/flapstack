"use client"

import { cn } from "../../../lib/utils"
import { toast } from "sonner"
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  memo,
} from "react"
import { createFileIconElement } from "./agents-file-mention"
import { MENTION_PREFIXES } from "./mention-prefixes"
import { pasteFromContextMenu } from "../utils/context-paste"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../../components/ui/context-menu"

const LARGE_TEXT_THRESHOLD = 10000

export interface FileMentionOption {
  id: string
  label: string
  path: string
  repository: string
  truncatedPath?: string
  additions?: number
  deletions?: number
  type?: "file" | "folder" | "skill" | "agent" | "category" | "tool"
  description?: string
  tools?: string[]
  model?: string
  source?: "user" | "project" | "plugin"
  mcpServer?: string
}

export { MENTION_PREFIXES } from "./mention-prefixes"

type TriggerPayload = {
  searchText: string
  rect: DOMRect
}

export type SlashTriggerPayload = TriggerPayload

export type AgentsMentionsEditorHandle = {
  readonly element: HTMLDivElement | null
  focus: () => void
  blur: () => void
  insertMention: (option: FileMentionOption) => void
  getValue: () => string
  setValue: (value: string) => void
  clear: () => void
  clearSlashCommand: () => void
}

type AgentsMentionsEditorProps = {
  initialValue?: string
  onTrigger: (payload: TriggerPayload) => void
  onCloseTrigger: () => void
  onSlashTrigger?: (payload: TriggerPayload) => void
  onCloseSlashTrigger?: () => void
  onContentChange?: (hasContent: boolean) => void
  placeholder?: string
  className?: string
  onSubmit?: () => void
  onQueueSubmit?: () => void
  onForceSubmit?: () => void
  disabled?: boolean
  onPaste?: (e: React.ClipboardEvent) => void
  onShiftTab?: () => void
  onFocus?: () => void
  onBlur?: () => void
  onHistoryNavigate?: (direction: "up" | "down") => boolean
}

function appendText(root: HTMLElement, text: string) {
  if (text) {
    root.appendChild(document.createTextNode(text))
  }
}

function createMentionNode(option: FileMentionOption): HTMLSpanElement {
  const span = document.createElement("span")
  span.setAttribute("contenteditable", "false")
  span.setAttribute("data-mention-id", option.id)
  span.setAttribute("data-mention-type", option.type || "file")
  span.className =
    "inline-flex items-center gap-1 px-[6px] py-[1px] rounded-[4px] text-sm align-middle bg-black/[0.04] dark:bg-white/[0.08] text-foreground/80 [&.mention-selected]:bg-primary/70 [&.mention-selected]:text-primary-foreground"

  const iconElement = createFileIconElement(option.label, option.type)
  span.appendChild(iconElement)

  const label = document.createElement("span")
  label.textContent = option.label

  span.appendChild(label)
  return span
}

function serializeContent(root: HTMLElement): string {
  let result = ""
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node: Node | null = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent || ""
      node = walker.nextNode()
      continue
    }
    const el = node as HTMLElement
    if (el.tagName === "BR") {
      result += "\n"
      node = walker.nextNode()
      continue
    }
    if (el.tagName === "DIV" && el !== root) {
      if (result.length > 0 && !result.endsWith("\n")) {
        result += "\n"
      }
      node = walker.nextNode()
      continue
    }
    if (el.hasAttribute("data-ultrathink")) {
      result += el.textContent || ""
      let next: Node | null = el.nextSibling
      if (next) {
        walker.currentNode = next
        node = next
        continue
      }
      let parent: Node | null = el.parentNode
      while (parent && !parent.nextSibling) parent = parent.parentNode
      if (parent && parent.nextSibling) {
        walker.currentNode = parent.nextSibling
        node = parent.nextSibling
      } else {
        node = null
      }
      continue
    }
    if (el.hasAttribute("data-mention-id")) {
      const id = el.getAttribute("data-mention-id") || ""
      result += `@[${id}]`
      let next: Node | null = el.nextSibling
      if (next) {
        walker.currentNode = next
        node = next
        continue
      }
      let parent: Node | null = el.parentNode
      while (parent && !parent.nextSibling) parent = parent.parentNode
      if (parent && parent.nextSibling) {
        walker.currentNode = parent.nextSibling
        node = parent.nextSibling
      } else {
        node = null
      }
      continue
    }
    node = walker.nextNode()
  }
  return result
}

function buildContentFromSerialized(
  root: HTMLElement,
  serialized: string,
  resolveMention?: (id: string) => FileMentionOption | null,
) {
  while (root.firstChild) {
    root.removeChild(root.firstChild)
  }

  const regex = /@\[([^\]]+)\]/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(serialized)) !== null) {
    if (match.index > lastIndex) {
      appendText(root, serialized.slice(lastIndex, match.index))
    }
    const id = match[1]
    let option: FileMentionOption | null = null
    if (resolveMention) {
      option = resolveMention(id)
    }
    if (
      !option &&
      (id.startsWith(MENTION_PREFIXES.FILE) || id.startsWith(MENTION_PREFIXES.FOLDER))
    ) {
      const parts = id.split(":")
      if (parts.length >= 3) {
        const type = parts[0] as "file" | "folder"
        const repo = parts[1]
        const path = parts.slice(2).join(":")
        const name = path.split("/").pop() || path
        option = { id, label: name, path, repository: repo, type }
      }
    }
    if (!option && id.startsWith(MENTION_PREFIXES.SKILL)) {
      const skillName = id.slice(MENTION_PREFIXES.SKILL.length)
      option = {
        id,
        label: skillName,
        path: "",
        repository: "",
        type: "skill",
      }
    }
    if (!option && id.startsWith(MENTION_PREFIXES.AGENT)) {
      const agentName = id.slice(MENTION_PREFIXES.AGENT.length)
      option = {
        id,
        label: agentName,
        path: "",
        repository: "",
        type: "agent",
      }
    }
    if (!option && id.startsWith(MENTION_PREFIXES.TOOL)) {
      const toolPath = id.slice(MENTION_PREFIXES.TOOL.length)
      if (toolPath.startsWith("mcp__")) {
        const parts = toolPath.split("__")
        const toolName = parts.length >= 3 ? parts.slice(2).join("__") : toolPath
        const displayName = toolName
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase())
          .trim()
        option = {
          id,
          label: displayName,
          path: toolPath,
          repository: "",
          type: "tool",
        }
      } else {
        option = {
          id,
          label: toolPath,
          path: toolPath,
          repository: "",
          type: "tool",
        }
      }
    }
    if (option) {
      root.appendChild(createMentionNode(option))
      root.appendChild(document.createTextNode(" "))
    } else {
      root.appendChild(document.createTextNode(`@[${id}]`))
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < serialized.length) {
    appendText(root, serialized.slice(lastIndex))
  }
}

interface TreeWalkResult {
  serialized: string
  textBeforeCursor: string
  atPosition: { node: Node; offset: number } | null
  atIndex: number
  slashPosition: { node: Node; offset: number } | null
  slashIndex: number
}

function walkTreeOnce(root: HTMLElement, range: Range | null): TreeWalkResult {
  let serialized = ""
  let textBeforeCursor = ""
  let reachedCursor = false
  let atPosition: { node: Node; offset: number } | null = null
  let atIndex = -1
  let slashPosition: { node: Node; offset: number } | null = null
  let slashIndex = -1

  let cursorInRoot = false
  let cursorRootOffset = 0
  if (range && range.endContainer === root) {
    cursorInRoot = true
    cursorRootOffset = range.endOffset
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node: Node | null = walker.nextNode()

  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ""

      const cursorInThisNode = range && !reachedCursor && node === range.endContainer

      let cursorAtRootBoundary = false
      if (cursorInRoot && !reachedCursor && node.parentNode === root) {
        const children = Array.from(root.childNodes)
        const nodeIndex = children.indexOf(node as ChildNode)
        if (nodeIndex >= cursorRootOffset) {
          cursorAtRootBoundary = true
        }
      }

      if (cursorInThisNode) {
        const cursorOffset = range!.endOffset
        textBeforeCursor += text.slice(0, cursorOffset)
        reachedCursor = true

        const textBeforeInNode = text.slice(0, cursorOffset)
        const localAtIdx = textBeforeInNode.lastIndexOf("@")
        if (localAtIdx !== -1) {
          const globalAtIdx = serialized.length + localAtIdx

          const textUpToAt = serialized + textBeforeInNode.slice(0, localAtIdx)
          const charBefore = globalAtIdx > 0 ? textUpToAt.charAt(globalAtIdx - 1) : null
          const isStandaloneAt = charBefore === null || /\s/.test(charBefore)

          if (isStandaloneAt && globalAtIdx > atIndex) {
            const afterAt = textBeforeCursor.slice(textBeforeCursor.lastIndexOf("@") + 1)
            const hasNewline = afterAt.includes("\n")
            const hasDoubleSpace = afterAt.includes("  ")
            if (!hasNewline && !hasDoubleSpace) {
              atIndex = globalAtIdx
              atPosition = { node, offset: localAtIdx }
            }
          }
        }

        for (let i = 0; i < textBeforeInNode.length; i++) {
          if (textBeforeInNode[i] === "/") {
            const globalSlashIdx = serialized.length + i
            const charBefore =
              globalSlashIdx === 0
                ? null
                : (serialized + textBeforeInNode.slice(0, i)).charAt(globalSlashIdx - 1)
            if (charBefore === null || charBefore === "\n") {
              const afterSlash = textBeforeCursor.slice(globalSlashIdx + 1)
              if (!afterSlash.includes(" ") && !afterSlash.includes("\n")) {
                slashIndex = globalSlashIdx
                slashPosition = { node, offset: i }
              }
            }
          }
        }
      } else if (cursorAtRootBoundary) {
        reachedCursor = true
      } else if (!reachedCursor) {
        textBeforeCursor += text
        const localAtIdx = text.lastIndexOf("@")
        if (localAtIdx !== -1) {
          const globalAtIdx = serialized.length + localAtIdx
          const textUpToAt = serialized + text.slice(0, localAtIdx)
          const charBefore = globalAtIdx > 0 ? textUpToAt.charAt(globalAtIdx - 1) : null
          const isStandaloneAt = charBefore === null || /\s/.test(charBefore)

          if (isStandaloneAt) {
            atIndex = globalAtIdx
            atPosition = { node, offset: localAtIdx }
          }
        }
      }

      serialized += text
      node = walker.nextNode()
      continue
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement

      if (el.hasAttribute("data-ultrathink")) {
        const text = el.textContent || ""
        serialized += text
        if (!reachedCursor) {
          textBeforeCursor += text
        }

        let next: Node | null = el.nextSibling
        if (next) {
          walker.currentNode = next
          node = next
          continue
        }
        let parent: Node | null = el.parentNode
        while (parent && !parent.nextSibling) parent = parent.parentNode
        if (parent && parent.nextSibling) {
          walker.currentNode = parent.nextSibling
          node = parent.nextSibling
          continue
        }
        node = null
        continue
      }

      if (el.hasAttribute("data-mention-id")) {
        const id = el.getAttribute("data-mention-id") || ""
        const mentionToken = `@[${id}]`
        serialized += mentionToken
        if (!reachedCursor) {
          textBeforeCursor += mentionToken
        }

        let next: Node | null = el.nextSibling
        if (next) {
          walker.currentNode = next
          node = next
          continue
        }
        let parent: Node | null = el.parentNode
        while (parent && !parent.nextSibling) parent = parent.parentNode
        if (parent && parent.nextSibling) {
          walker.currentNode = parent.nextSibling
          node = parent.nextSibling
          continue
        }
        node = null
        continue
      }
    }

    node = walker.nextNode()
  }

  if (atIndex !== -1) {
    const afterAt = textBeforeCursor.slice(atIndex + 1)
    const hasNewline = afterAt.includes("\n")
    const hasDoubleSpace = afterAt.includes("  ")
    if (hasNewline || hasDoubleSpace) {
      atIndex = -1
      atPosition = null
    }
  }

  if (slashIndex !== -1) {
    const afterSlash = textBeforeCursor.slice(slashIndex + 1)
    if (afterSlash.includes(" ") || afterSlash.includes("\n")) {
      slashIndex = -1
      slashPosition = null
    }
  }

  return {
    serialized,
    textBeforeCursor,
    atPosition,
    atIndex,
    slashPosition,
    slashIndex,
  }
}

export const AgentsMentionsEditor = memo(
  forwardRef<AgentsMentionsEditorHandle, AgentsMentionsEditorProps>(function AgentsMentionsEditor(
    {
      initialValue,
      onTrigger,
      onCloseTrigger,
      onSlashTrigger,
      onCloseSlashTrigger,
      onContentChange,
      placeholder,
      className,
      onSubmit,
      onQueueSubmit,
      onForceSubmit,
      disabled,
      onPaste,
      onShiftTab,
      onFocus,
      onBlur,
      onHistoryNavigate,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement>(null)
    const contextSelectionRef = useRef<Range | null>(null)
    const triggerActive = useRef(false)
    const triggerStartIndex = useRef<number | null>(null)
    const slashTriggerActive = useRef(false)
    const slashTriggerStartIndex = useRef<number | null>(null)
    const [hasContent, setHasContent] = useState(false)

    interface UndoState {
      html: string
      cursorOffset: number
    }
    const undoStack = useRef<UndoState[]>([])
    const redoStack = useRef<UndoState[]>([])
    const isUndoRedo = useRef(false)
    const lastSavedHtml = useRef<string>("")
    const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    const getCurrentState = useCallback((): UndoState | null => {
      if (!editorRef.current) return null
      const html = editorRef.current.innerHTML
      const sel = window.getSelection()
      let cursorOffset = 0
      if (sel && sel.rangeCount > 0 && editorRef.current.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0)
        const walker = document.createTreeWalker(
          editorRef.current,
          NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        )
        let node: Node | null = walker.nextNode()
        while (node) {
          if (node === range.startContainer) {
            cursorOffset += range.startOffset
            break
          }
          if (node.nodeType === Node.TEXT_NODE) {
            cursorOffset += node.textContent?.length || 0
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as HTMLElement
            if (el.hasAttribute("data-mention-id")) {
              cursorOffset += 1
              const nextSibling = walker.nextSibling()
              if (nextSibling) {
                node = nextSibling
                continue
              }
            }
          }
          node = walker.nextNode()
        }
      }
      return { html, cursorOffset }
    }, [])

    const saveUndoState = useCallback(() => {
      if (!editorRef.current || isUndoRedo.current) return
      const state = getCurrentState()
      if (!state) return
      if (state.html === lastSavedHtml.current) return
      lastSavedHtml.current = state.html
      undoStack.current.push(state)
      redoStack.current = []
      if (undoStack.current.length > 100) {
        undoStack.current.shift()
      }
    }, [getCurrentState])

    const debouncedSaveUndoState = useCallback(() => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current)
      }
      debounceTimer.current = setTimeout(() => {
        saveUndoState()
        debounceTimer.current = null
      }, 500)
    }, [saveUndoState])

    const immediateSaveUndoState = useCallback(() => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current)
        debounceTimer.current = null
      }
      saveUndoState()
    }, [saveUndoState])

    const restoreCursor = useCallback((offset: number) => {
      if (!editorRef.current) return
      const sel = window.getSelection()
      if (!sel) return

      let currentOffset = 0
      const walker = document.createTreeWalker(
        editorRef.current,
        NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      )
      let node: Node | null = walker.nextNode()
      let lastTextNode: Text | null = null
      let lastTextNodeOffset = 0

      while (node) {
        if (node.nodeType === Node.TEXT_NODE) {
          const textNode = node as Text
          const nodeLength = textNode.textContent?.length || 0
          if (currentOffset + nodeLength >= offset) {
            const range = document.createRange()
            range.setStart(textNode, Math.min(offset - currentOffset, nodeLength))
            range.collapse(true)
            sel.removeAllRanges()
            sel.addRange(range)
            return
          }
          lastTextNode = textNode
          lastTextNodeOffset = nodeLength
          currentOffset += nodeLength
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as HTMLElement
          if (el.hasAttribute("data-mention-id")) {
            if (currentOffset + 1 >= offset) {
              const range = document.createRange()
              range.setStartAfter(el)
              range.collapse(true)
              sel.removeAllRanges()
              sel.addRange(range)
              return
            }
            currentOffset += 1
            const nextSibling = walker.nextSibling()
            if (nextSibling) {
              node = nextSibling
              continue
            }
          }
        }
        node = walker.nextNode()
      }

      sel.selectAllChildren(editorRef.current)
      sel.collapseToEnd()
    }, [])

    useEffect(() => {
      return () => {
        if (debounceTimer.current) {
          clearTimeout(debounceTimer.current)
        }
      }
    }, [])

    const resolveMention = useCallback((id: string): FileMentionOption | null => {
      if (id.startsWith(MENTION_PREFIXES.FILE) || id.startsWith(MENTION_PREFIXES.FOLDER)) {
        const parts = id.split(":")
        if (parts.length >= 3) {
          const type = parts[0] as "file" | "folder"
          const repo = parts[1]
          const path = parts.slice(2).join(":")
          const name = path.split("/").pop() || path
          return { id, label: name, path, repository: repo, type }
        }
      }
      if (id.startsWith(MENTION_PREFIXES.SKILL)) {
        const skillName = id.slice(MENTION_PREFIXES.SKILL.length)
        return {
          id,
          label: skillName,
          path: "",
          repository: "",
          type: "skill",
        }
      }
      if (id.startsWith(MENTION_PREFIXES.AGENT)) {
        const agentName = id.slice(MENTION_PREFIXES.AGENT.length)
        return {
          id,
          label: agentName,
          path: "",
          repository: "",
          type: "agent",
        }
      }
      if (id.startsWith(MENTION_PREFIXES.TOOL)) {
        const toolPath = id.slice(MENTION_PREFIXES.TOOL.length)
        if (toolPath.startsWith("mcp__")) {
          const parts = toolPath.split("__")
          const toolName = parts.length >= 3 ? parts.slice(2).join("__") : toolPath
          const displayName = toolName
            .replace(/_/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase())
            .trim()
          return {
            id,
            label: displayName,
            path: toolPath,
            repository: "",
            type: "tool",
          }
        }
        return {
          id,
          label: toolPath,
          path: toolPath,
          repository: "",
          type: "tool",
        }
      }
      return null
    }, [])

    useEffect(() => {
      if (editorRef.current && initialValue) {
        buildContentFromSerialized(editorRef.current, initialValue, resolveMention)
        setHasContent(!!initialValue)
      }
      if (editorRef.current) {
        lastSavedHtml.current = editorRef.current.innerHTML
        undoStack.current = [{ html: editorRef.current.innerHTML, cursorOffset: 0 }]
      }
    }, [])

    useEffect(() => {
      let rafId: number | null = null
      let lastRun = 0
      const THROTTLE_MS = 100

      const handleSelectionChange = () => {
        const now = Date.now()

        if (now - lastRun < THROTTLE_MS) {
          if (rafId) cancelAnimationFrame(rafId)
          rafId = requestAnimationFrame(() => {
            lastRun = Date.now()
            updateMentionHighlights()
          })
          return
        }

        lastRun = now
        updateMentionHighlights()
      }

      const updateMentionHighlights = () => {
        if (!editorRef.current) return

        const selection = window.getSelection()
        if (!selection || selection.rangeCount === 0) {
          const mentions = editorRef.current.querySelectorAll("[data-mention-id]")
          mentions.forEach((mention) => {
            const mentionEl = mention as HTMLElement
            mentionEl.classList.remove("mention-selected")
          })
          return
        }

        const range = selection.getRangeAt(0)

        const commonAncestor = range.commonAncestorContainer
        const isInEditor = editorRef.current.contains(
          commonAncestor.nodeType === Node.ELEMENT_NODE
            ? commonAncestor
            : commonAncestor.parentElement,
        )

        if (!isInEditor) return

        const mentions = editorRef.current.querySelectorAll("[data-mention-id]")

        mentions.forEach((mention) => {
          const mentionEl = mention as HTMLElement

          if (range.intersectsNode(mentionEl)) {
            mentionEl.classList.add("mention-selected")
          } else {
            mentionEl.classList.remove("mention-selected")
          }
        })
      }

      document.addEventListener("selectionchange", handleSelectionChange)
      return () => {
        document.removeEventListener("selectionchange", handleSelectionChange)
        if (rafId) cancelAnimationFrame(rafId)
      }
    }, [])

    const triggerDetectionTimeout = useRef<number | null>(null)

    const handleInput = useCallback(() => {
      if (!editorRef.current) return

      debouncedSaveUndoState()

      const content = editorRef.current.textContent || ""
      const newHasContent = !!content
      setHasContent(newHasContent)
      onContentChange?.(newHasContent)

      if (content.length > LARGE_TEXT_THRESHOLD) {
        if (triggerActive.current) {
          triggerActive.current = false
          triggerStartIndex.current = null
          onCloseTrigger()
        }
        if (slashTriggerActive.current) {
          slashTriggerActive.current = false
          slashTriggerStartIndex.current = null
          onCloseSlashTrigger?.()
        }
        return
      }

      if (triggerDetectionTimeout.current) {
        clearTimeout(triggerDetectionTimeout.current)
      }

      const runTriggerDetection = () => {
        if (!editorRef.current) return

        const sel = window.getSelection()
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null

        if (range && !range.collapsed) {
          if (triggerActive.current) {
            triggerActive.current = false
            triggerStartIndex.current = null
            onCloseTrigger()
          }
          if (slashTriggerActive.current) {
            slashTriggerActive.current = false
            slashTriggerStartIndex.current = null
            onCloseSlashTrigger?.()
          }
          return
        }

        const { textBeforeCursor, atPosition, atIndex, slashPosition, slashIndex } = walkTreeOnce(
          editorRef.current,
          range,
        )

        if (atIndex !== -1 && atPosition) {
          triggerActive.current = true
          triggerStartIndex.current = atIndex

          if (slashTriggerActive.current) {
            slashTriggerActive.current = false
            slashTriggerStartIndex.current = null
            onCloseSlashTrigger?.()
          }

          const afterAt = textBeforeCursor.slice(atIndex + 1)

          if (range && editorRef.current) {
            const tempRange = document.createRange()
            tempRange.setStart(range.endContainer, range.endOffset)
            tempRange.setEnd(range.endContainer, range.endOffset)
            const cursorRect = tempRange.getBoundingClientRect()

            const rect = new DOMRect(cursorRect.left, cursorRect.top, 0, cursorRect.height)

            onTrigger({ searchText: afterAt, rect })
            return
          }
        }

        if (triggerActive.current) {
          triggerActive.current = false
          triggerStartIndex.current = null
          onCloseTrigger()
        }

        if (slashIndex !== -1 && slashPosition && onSlashTrigger) {
          slashTriggerActive.current = true
          slashTriggerStartIndex.current = slashIndex

          const afterSlash = textBeforeCursor.slice(slashIndex + 1)

          if (range && editorRef.current) {
            const tempRange = document.createRange()
            tempRange.setStart(range.endContainer, range.endOffset)
            tempRange.setEnd(range.endContainer, range.endOffset)
            const cursorRect = tempRange.getBoundingClientRect()

            const rect = new DOMRect(cursorRect.left, cursorRect.top, 0, cursorRect.height)

            onSlashTrigger({ searchText: afterSlash, rect })
            return
          }
        }

        if (slashTriggerActive.current) {
          slashTriggerActive.current = false
          slashTriggerStartIndex.current = null
          onCloseSlashTrigger?.()
        }
      }

      if (triggerDetectionTimeout.current) {
        cancelAnimationFrame(triggerDetectionTimeout.current)
      }
      triggerDetectionTimeout.current = requestAnimationFrame(runTriggerDetection)
    }, [
      onContentChange,
      onTrigger,
      onCloseTrigger,
      onSlashTrigger,
      onCloseSlashTrigger,
      debouncedSaveUndoState,
    ])

    useEffect(() => {
      return () => {
        if (triggerDetectionTimeout.current) {
          cancelAnimationFrame(triggerDetectionTimeout.current)
        }
      }
    }, [])

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if ((e.metaKey || e.ctrlKey) && ["z", "y"].includes(e.key.toLowerCase())) {
          if (debounceTimer.current) {
            clearTimeout(debounceTimer.current)
            debounceTimer.current = null
          }
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
          e.preventDefault()
          const currentState = getCurrentState()
          while (
            undoStack.current.at(-1)?.html === currentState?.html &&
            undoStack.current.length
          ) {
            undoStack.current.pop()
          }
          const state = undoStack.current.pop()
          if (state) {
            isUndoRedo.current = true

            if (currentState) {
              redoStack.current.push(currentState)
            }

            if (editorRef.current) {
              editorRef.current.innerHTML = state.html
              lastSavedHtml.current = state.html
              restoreCursor(state.cursorOffset)
              const newHasContent = !!editorRef.current.textContent
              setHasContent(newHasContent)
              onContentChange?.(newHasContent)
            }

            isUndoRedo.current = false
          }
          return
        }

        if (
          (e.metaKey || e.ctrlKey) &&
          ((e.key.toLowerCase() === "z" && e.shiftKey) || e.key.toLowerCase() === "y")
        ) {
          e.preventDefault()
          if (redoStack.current.length > 0) {
            isUndoRedo.current = true

            const currentState = getCurrentState()
            if (currentState) {
              undoStack.current.push(currentState)
            }

            const state = redoStack.current.pop()!
            if (editorRef.current) {
              editorRef.current.innerHTML = state.html
              lastSavedHtml.current = state.html
              restoreCursor(state.cursorOffset)
              const newHasContent = !!editorRef.current.textContent
              setHasContent(newHasContent)
              onContentChange?.(newHasContent)
            }

            isUndoRedo.current = false
          }
          return
        }

        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          if (triggerActive.current || slashTriggerActive.current) {
            return
          }
          e.preventDefault()
          if ((e.ctrlKey || e.metaKey) && onQueueSubmit) {
            onQueueSubmit()
          } else if (e.altKey && onForceSubmit) {
            onForceSubmit()
          } else {
            onSubmit?.()
          }
        }
        if (e.key === "Escape") {
          if (triggerActive.current) {
            e.preventDefault()
            triggerActive.current = false
            triggerStartIndex.current = null
            onCloseTrigger()
            return
          }
          if (slashTriggerActive.current) {
            e.preventDefault()
            slashTriggerActive.current = false
            slashTriggerStartIndex.current = null
            onCloseSlashTrigger?.()
            return
          }
          editorRef.current?.blur()
        }
        if (e.key === "Tab" && e.shiftKey) {
          e.preventDefault()
          onShiftTab?.()
        }
        if (
          (e.key === "ArrowUp" || e.key === "ArrowDown") &&
          !e.shiftKey &&
          !e.altKey &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.nativeEvent.isComposing &&
          !triggerActive.current &&
          !slashTriggerActive.current &&
          onHistoryNavigate
        ) {
          const handled = onHistoryNavigate(e.key === "ArrowUp" ? "up" : "down")
          if (handled) {
            e.preventDefault()
          }
        }
      },
      [
        onSubmit,
        onQueueSubmit,
        onForceSubmit,
        onCloseTrigger,
        onCloseSlashTrigger,
        onShiftTab,
        onHistoryNavigate,
        restoreCursor,
        onContentChange,
        getCurrentState,
      ],
    )

    useImperativeHandle(
      ref,
      () => ({
        element: editorRef.current,
        focus: () => {
          const editor = editorRef.current
          if (!editor) return

          editor.focus()

          const sel = window.getSelection()
          if (sel && sel.rangeCount === 0) {
            sel.selectAllChildren(editor)
            sel.collapseToEnd()
          }
        },

        blur: () => {
          const editor = editorRef.current
          if (!editor) return
          editor.blur()
        },

        getValue: () => {
          if (!editorRef.current) return ""
          return serializeContent(editorRef.current)
        },

        setValue: (value: string) => {
          if (!editorRef.current) return
          buildContentFromSerialized(editorRef.current, value, resolveMention)
          const newHasContent = !!value
          setHasContent(newHasContent)
          onContentChange?.(newHasContent)

          if (newHasContent) {
            const sel = window.getSelection()
            if (sel) {
              sel.selectAllChildren(editorRef.current)
              sel.collapseToEnd()
            }
          }
        },

        clear: () => {
          if (!editorRef.current) return
          editorRef.current.innerHTML = ""
          setHasContent(false)
          onContentChange?.(false)
          triggerActive.current = false
          triggerStartIndex.current = null
          slashTriggerActive.current = false
          slashTriggerStartIndex.current = null
        },

        clearSlashCommand: () => {
          if (!editorRef.current || slashTriggerStartIndex.current === null) return

          const sel = window.getSelection()
          if (!sel || sel.rangeCount === 0) {
            editorRef.current.innerHTML = ""
            setHasContent(false)
            onContentChange?.(false)
            slashTriggerActive.current = false
            slashTriggerStartIndex.current = null
            onCloseSlashTrigger?.()
            return
          }

          const range = sel.getRangeAt(0)
          const node = range.startContainer

          if (node.nodeType === Node.TEXT_NODE) {
            const text = node.textContent || ""
            let localSlashPosition: number | null = null
            let serializedCharCount = 0

            const walker = document.createTreeWalker(
              editorRef.current,
              NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
            )
            let walkNode: Node | null = walker.nextNode()

            while (walkNode) {
              if (walkNode === node) {
                localSlashPosition = slashTriggerStartIndex.current! - serializedCharCount
                break
              }

              if (walkNode.nodeType === Node.TEXT_NODE) {
                serializedCharCount += (walkNode.textContent || "").length
              } else if (walkNode.nodeType === Node.ELEMENT_NODE) {
                const el = walkNode as HTMLElement
                if (el.hasAttribute("data-mention-id")) {
                  const id = el.getAttribute("data-mention-id") || ""
                  serializedCharCount += `@[${id}]`.length
                  const next: Node | null = el.nextSibling
                  if (next) {
                    walker.currentNode = next
                    walkNode = next
                    continue
                  }
                }
              }
              walkNode = walker.nextNode()
            }

            if (localSlashPosition === null || localSlashPosition < 0) {
              slashTriggerActive.current = false
              slashTriggerStartIndex.current = null
              onCloseSlashTrigger?.()
              return
            }

            const beforeSlash = text.slice(0, localSlashPosition)
            const afterCursor = text.slice(range.startOffset)
            node.textContent = beforeSlash + afterCursor

            const newRange = document.createRange()
            newRange.setStart(node, localSlashPosition)
            newRange.collapse(true)
            sel.removeAllRanges()
            sel.addRange(newRange)

            const newContent = editorRef.current.textContent
            setHasContent(!!newContent)
            onContentChange?.(!!newContent)
          }

          slashTriggerActive.current = false
          slashTriggerStartIndex.current = null
          onCloseSlashTrigger?.()
        },

        insertMention: (option: FileMentionOption) => {
          if (!editorRef.current) return

          immediateSaveUndoState()

          const sel = window.getSelection()
          const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null

          if (
            range &&
            range.startContainer.nodeType === Node.TEXT_NODE &&
            triggerStartIndex.current !== null
          ) {
            const node = range.startContainer
            const text = node.textContent || ""

            let localAtPosition = 0
            let serializedCharCount = 0

            const walker = document.createTreeWalker(
              editorRef.current,
              NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
            )
            let walkNode: Node | null = walker.nextNode()

            while (walkNode) {
              if (walkNode === node) {
                localAtPosition = triggerStartIndex.current - serializedCharCount
                break
              }

              if (walkNode.nodeType === Node.TEXT_NODE) {
                serializedCharCount += (walkNode.textContent || "").length
              } else if (walkNode.nodeType === Node.ELEMENT_NODE) {
                const el = walkNode as HTMLElement
                if (el.hasAttribute("data-mention-id")) {
                  const id = el.getAttribute("data-mention-id") || ""
                  serializedCharCount += `@[${id}]`.length
                  let next: Node | null = el.nextSibling
                  if (next) {
                    walker.currentNode = next
                    walkNode = next
                    continue
                  }
                }
              }
              walkNode = walker.nextNode()
            }

            const beforeAt = text.slice(0, localAtPosition)
            const afterCursor = text.slice(range.startOffset)
            node.textContent = beforeAt + afterCursor

            const mentionNode = createMentionNode(option)
            const newRange = document.createRange()
            newRange.setStart(node, localAtPosition)
            newRange.collapse(true)
            newRange.insertNode(mentionNode)

            const space = document.createTextNode(" ")
            mentionNode.after(space)
            newRange.setStartAfter(space)
            newRange.collapse(true)
            sel!.removeAllRanges()
            sel!.addRange(newRange)

            setHasContent(true)

            triggerActive.current = false
            triggerStartIndex.current = null
            onCloseTrigger()
          } else {
            const mentionNode = createMentionNode(option)
            const space = document.createTextNode(" ")

            const editorEl = editorRef.current
            let inserted = false

            if (range && editorEl.contains(range.startContainer)) {
              range.collapse(false)
              range.insertNode(space)
              range.insertNode(mentionNode)
              inserted = true
            }

            if (!inserted) {
              let target: Node = editorEl
              while (target.lastChild && target.lastChild.nodeType === Node.ELEMENT_NODE) {
                const el = target.lastChild as HTMLElement
                if (el.hasAttribute("data-mention-id") || el.tagName === "BR") break
                target = el
              }
              target.appendChild(mentionNode)
              target.appendChild(space)
            }

            const newRange = document.createRange()
            newRange.setStartAfter(space)
            newRange.collapse(true)

            if (sel) {
              sel.removeAllRanges()
              sel.addRange(newRange)
            }

            setHasContent(true)
            onContentChange?.(true)
          }
        },
      }),
      [
        onCloseTrigger,
        onCloseSlashTrigger,
        resolveMention,
        onContentChange,
        immediateSaveUndoState,
      ],
    )

    return (
      <div className="relative">
        {!hasContent && placeholder && (
          <div className="pointer-events-none absolute left-1 top-1 text-sm text-muted-foreground/60 whitespace-pre-wrap">
            {placeholder}
          </div>
        )}
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={editorRef}
              contentEditable={!disabled}
              suppressContentEditableWarning
              spellCheck={false}
              onInput={handleInput}
              onKeyDown={handleKeyDown}
              onContextMenu={() => {
                const selection = window.getSelection()
                contextSelectionRef.current = selection?.rangeCount
                  ? selection.getRangeAt(0).cloneRange()
                  : null
              }}
              onPaste={(e) => {
                immediateSaveUndoState()
                onPaste?.(e)
              }}
              onFocus={onFocus}
              onBlur={onBlur}
              className={cn(
                "min-h-[24px] outline-none whitespace-pre-wrap break-words text-sm relative",
                disabled && "opacity-50 cursor-not-allowed",
                className,
              )}
            />
          </ContextMenuTrigger>
          <ContextMenuContent className="w-40">
            <ContextMenuItem
              disabled={disabled}
              onSelect={() => {
                const editor = editorRef.current
                if (!editor) return

                pasteFromContextMenu(editor, contextSelectionRef.current).catch(() => {
                  if (editorRef.current === editor && editor.isConnected) {
                    toast.error("Could not paste this content.")
                  }
                })
              }}
            >
              Paste
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
    )
  }),
)
