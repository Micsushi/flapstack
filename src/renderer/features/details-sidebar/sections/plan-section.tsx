"use client"

import { memo, useCallback, useEffect, useMemo, useRef } from "react"
import { useAtom } from "jotai"
import { IconSpinner, PlanIcon } from "../../../components/ui/icons"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { trpc } from "../../../lib/trpc"
import { toDurablePlanFileTarget } from "../../../lib/file-target"
import { planContentCacheAtomFamily } from "../atoms"

interface PlanSectionProps {
  chatId: string
  planPath: string | null
  worktreePath: string | null
  refetchTrigger?: number
  isExpanded?: boolean
}

export const PlanSection = memo(function PlanSection({
  chatId,
  planPath,
  worktreePath,
  refetchTrigger,
  isExpanded = false,
}: PlanSectionProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const topGradientRef = useRef<HTMLDivElement>(null)
  const bottomGradientRef = useRef<HTMLDivElement>(null)

  const [planCache, setPlanCache] = useAtom(planContentCacheAtomFamily(chatId))
  const fileTarget = useMemo(
    () => toDurablePlanFileTarget(worktreePath, chatId, planPath),
    [worktreePath, chatId, planPath],
  )

  const {
    data: planContent,
    isLoading,
    error,
    refetch,
  } = trpc.files.readFile.useQuery(
    fileTarget ?? { rootPath: worktreePath || "invalid", relativePath: "invalid" },
    { enabled: !!fileTarget },
  )

  useEffect(() => {
    if (planContent !== undefined && planPath) {
      setPlanCache({
        content: planContent,
        planPath,
        isReady: true,
      })
    }
  }, [planContent, planPath, setPlanCache])

  useEffect(() => {
    if (refetchTrigger && fileTarget) {
      refetch().catch(() => console.warn("Could not refresh the plan"))
    }
  }, [refetchTrigger, fileTarget, refetch])

  const updateScrollGradients = useCallback(() => {
    const content = contentRef.current
    const topGradient = topGradientRef.current
    const bottomGradient = bottomGradientRef.current
    if (!content || !topGradient || !bottomGradient) return

    const { scrollTop, scrollHeight, clientHeight } = content
    const isScrollable = scrollHeight > clientHeight
    const isAtTop = scrollTop <= 1
    const isAtBottom = scrollTop + clientHeight >= scrollHeight - 1

    topGradient.style.opacity = isScrollable && !isAtTop ? "1" : "0"
    bottomGradient.style.opacity = isScrollable && !isAtBottom ? "1" : "0"
  }, [])

  useEffect(() => {
    const content = contentRef.current
    if (!content) return

    content.addEventListener("scroll", updateScrollGradients)
    updateScrollGradients()

    return () => content.removeEventListener("scroll", updateScrollGradients)
  }, [updateScrollGradients])

  useEffect(() => {
    updateScrollGradients()
  }, [planContent, updateScrollGradients])

  const displayContent = useMemo(() => {
    if (planContent !== undefined) return planContent
    if (planCache?.isReady && planCache.planPath === planPath) {
      return planCache.content
    }
    return null
  }, [planContent, planCache, planPath])

  const showLoading = isLoading && displayContent === null

  const showError = error && displayContent === null

  const planTitle = useMemo(() => {
    if (!displayContent) return "Plan"
    const match = displayContent.match(/^#\s+(.+)$/m)
    return match ? match[1] : "Plan"
  }, [displayContent])

  if (!planPath) {
    return null
  }

  if (showLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <IconSpinner className="h-5 w-5 text-muted-foreground" />
      </div>
    )
  }

  if (showError) {
    return (
      <div className="px-3 py-4 text-center">
        <p className="text-xs text-muted-foreground">Failed to load plan</p>
      </div>
    )
  }

  if (!displayContent) {
    return null
  }

  return (
    <div className="flex flex-col">
      <div className="relative">
        <div
          ref={topGradientRef}
          className="absolute top-0 left-0 right-0 h-6 pointer-events-none z-10 transition-opacity duration-150"
          style={{
            opacity: 0,
            background:
              "linear-gradient(to bottom, color-mix(in srgb, hsl(var(--muted)) 30%, hsl(var(--background))) 0%, transparent 100%)",
          }}
        />

        <div
          ref={contentRef}
          className={`px-2 py-2 overflow-y-auto allow-text-selection ${isExpanded ? "" : "max-h-64"}`}
          data-plan-path={planPath}
        >
          <ChatMarkdownRenderer content={displayContent} size="sm" />
        </div>

        <div
          ref={bottomGradientRef}
          className="absolute bottom-0 left-0 right-0 h-6 pointer-events-none z-10 transition-opacity duration-150"
          style={{
            opacity: 1,
            background: "linear-gradient(to top, hsl(var(--background)) 0%, transparent 100%)",
          }}
        />
      </div>
    </div>
  )
})
