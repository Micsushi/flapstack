"use client"

import { memo } from "react"
import { useAtomValue } from "jotai"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { QuestionIcon } from "../../../components/ui/icons"
import {
  QUESTIONS_SKIPPED_MESSAGE,
  QUESTIONS_TIMED_OUT_MESSAGE,
  askUserQuestionResultsAtom,
  pendingUserQuestionsAtom,
} from "../atoms"
import { areAskUserQuestionPropsEqual } from "./agent-tool-utils"

interface AgentAskUserQuestionToolProps {
  input: {
    questions?: Array<{
      question: string
      header: string
      options: Array<{ label: string; description: string }>
      multiSelect: boolean
    }>
  }
  result?:
    | {
        questions?: unknown
        answers?: Record<string, string>
      }
    | string
  errorText?: string
  state: "call" | "result"
  isError?: boolean
  isStreaming?: boolean
  toolCallId?: string
}

export const AgentAskUserQuestionTool = memo(function AgentAskUserQuestionTool({
  input,
  result,
  errorText,
  state,
  isError,
  isStreaming,
  toolCallId,
}: AgentAskUserQuestionToolProps) {
  const questions = input?.questions ?? []
  const questionCount = questions.length

  const resultsMap = useAtomValue(askUserQuestionResultsAtom)
  const realtimeResult = toolCallId ? resultsMap.get(toolCallId) : undefined

  const pendingQuestionsMap = useAtomValue(pendingUserQuestionsAtom)
  const isDialogShown = toolCallId
    ? Array.from(pendingQuestionsMap.values()).some((q) => q.toolUseId === toolCallId)
    : false

  const effectiveResult = realtimeResult ?? result

  const effectiveErrorText =
    errorText || (typeof effectiveResult === "string" ? effectiveResult : undefined)

  const answers =
    effectiveResult && typeof effectiveResult === "object" && "answers" in effectiveResult
      ? (effectiveResult as { answers?: Record<string, string> }).answers
      : null

  const isSkipped = effectiveErrorText === QUESTIONS_SKIPPED_MESSAGE
  const isTimedOut = effectiveErrorText === QUESTIONS_TIMED_OUT_MESSAGE
  const isCompleted = state === "result" && answers && !isSkipped && !isTimedOut && !isError

  if (state === "call" && (questionCount === 0 || (isStreaming && !isDialogShown))) {
    return (
      <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
        <TextShimmer className="text-xs" duration={1.5}>
          Asking question...
        </TextShimmer>
      </div>
    )
  }

  if (state === "result" && (isSkipped || isTimedOut)) {
    const firstQuestion = questions[0]?.header || questions[0]?.question
    return (
      <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
        <span>{firstQuestion || "Question"}</span>
        <span className="text-muted-foreground/50">•</span>
        <span>{isTimedOut ? "Timed out" : "Skipped"}</span>
      </div>
    )
  }

  if (state === "result" && isError) {
    return (
      <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
        <span>Question</span>
        <span className="text-muted-foreground/50">•</span>
        <span className="text-red-500">{effectiveErrorText || "Error"}</span>
      </div>
    )
  }

  if (isCompleted && answers) {
    const entries = Object.entries(answers)
    if (entries.length === 0) {
      return (
        <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
          <span>Question answered</span>
        </div>
      )
    }

    return (
      <div className="rounded-lg border border-border bg-muted/30 overflow-hidden mx-2">
        <div className="flex items-center gap-1.5 pl-2.5 pr-2 h-7 border-b border-border">
          <QuestionIcon className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">
            {entries.length === 1 ? "Answer" : "Answers"}
          </span>
        </div>
        <div className="flex flex-col gap-2 p-2.5 text-xs">
          {entries.map(([question, answer], idx) => (
            <div key={idx} className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground">{question}</span>
              <span className="text-muted-foreground">{answer}</span>
            </div>
          ))}
        </div>
      </div>
    )
  }

  const firstQuestion = questions[0]?.header || questions[0]?.question

  if (isStreaming) {
    return (
      <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
        <span>{firstQuestion || "Question"}</span>
        <span className="text-muted-foreground/50">•</span>
        <span>Waiting for response...</span>
      </div>
    )
  }

  if (state === "result" && realtimeResult && !answers && !isError && !isSkipped && !isTimedOut) {
    return (
      <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
        <span>{firstQuestion || "Question"}</span>
        <span className="text-muted-foreground/50">•</span>
        <span>Submitting...</span>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 py-1 px-2 text-xs text-muted-foreground">
      <span>{firstQuestion || "Question"}</span>
      <span className="text-muted-foreground/50">•</span>
      <span>Interrupted</span>
    </div>
  )
}, areAskUserQuestionPropsEqual)
