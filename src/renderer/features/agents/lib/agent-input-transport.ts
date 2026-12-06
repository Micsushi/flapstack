import type {
  AgentInputChunk,
  AgentInputOption,
  AgentInputQuestion,
  AgentInputSnapshot,
  AgentInputStatusEvent,
  RegisteredAgentInput,
} from "../../../../shared/agent-input"
import { appStore } from "../../../lib/jotai-store"
import {
  askUserQuestionResultsAtom,
  expiredUserQuestionsAtom,
  pendingUserQuestionsAtom,
  type PendingUserQuestions,
} from "../atoms"

type AgentInputTransportContext = {
  chatId: string
  subChatId: string
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isAgentInputChunk(chunk: unknown): chunk is AgentInputChunk {
  if (!chunk || typeof chunk !== "object") return false
  const { type, request, requestRevision, revision, event } =
    chunk as Partial<RegisteredAgentInput> & {
      type?: string
      revision?: number
      event?: AgentInputStatusEvent
    }
  if (!request || !isRevision(requestRevision) || requestRevision === 0) return false
  return (
    type === "agent-input-request" ||
    (type === "agent-input-status" && isRevision(revision) && revision > requestRevision && !!event)
  )
}

function toPendingAgentInput(
  { request, requestRevision }: RegisteredAgentInput,
  context: AgentInputTransportContext,
): PendingUserQuestions {
  return {
    subChatId: context.subChatId,
    parentChatId: context.chatId,
    toolUseId: request.requestId,
    request,
    requestRevision,
    questions: request.questions.map((question: AgentInputQuestion) => ({
      id: question.id,
      question: question.question,
      header: question.header ?? "Question",
      options: question.options.map((option: AgentInputOption) => ({
        id: option.id,
        label: option.label,
        description: option.description ?? "",
      })),
      multiSelect: question.multiSelect,
      allowCustom: question.allowCustom,
    })),
  }
}

export async function runQuestionAction(
  active: Set<string>,
  requestId: string,
  action: () => Promise<void>,
): Promise<boolean> {
  if (active.has(requestId)) return false
  active.add(requestId)
  try {
    await action()
    return true
  } finally {
    active.delete(requestId)
  }
}

export function withoutAgentQuestion(
  questions: Map<string, PendingUserQuestions>,
  subChatId: string,
  requestId: string,
): Map<string, PendingUserQuestions> {
  if (questions.get(subChatId)?.toolUseId !== requestId) return questions
  const next = new Map(questions)
  next.delete(subChatId)
  return next
}

type QuestionMessagePart = {
  type: string
  state?: string
  toolCallId?: string
  input?: unknown
}

export function shouldClearLegacyQuestion(
  pending: PendingUserQuestions,
  isStreaming: boolean,
  parts: readonly QuestionMessagePart[],
): boolean {
  if (pending.request) return false
  if (!isStreaming) return true

  let answered = false
  for (const part of parts) {
    if (part.type !== "tool-AskUserQuestion") continue
    if (
      part.state === "output-available" ||
      part.state === "output-error" ||
      part.state === "result"
    ) {
      if (part.toolCallId === pending.toolUseId) answered = true
    } else if (
      part.input &&
      typeof part.input === "object" &&
      "questions" in part.input &&
      part.input.questions
    ) {
      return false
    }
  }
  return answered
}

type LiveEntry = AgentInputSnapshot["entries"][number]

let snapshot: AgentInputSnapshot = { revision: 0, entries: [] }
const changes = new Map<number, { revision: number; entry?: LiveEntry }>()
const latestRequestByChat = new Map<string, number>()
const latestTerminalByRequest = new Map<string, number>()

function observeAgentInput(subChatId: string, requestRevision: number): number {
  const latest = latestRequestByChat.get(subChatId) ?? 0
  if (requestRevision <= latest) return latest
  latestRequestByChat.set(subChatId, requestRevision)

  const expired = appStore.get(expiredUserQuestionsAtom)
  const previous = expired.get(subChatId)
  if (previous && (previous.requestRevision ?? 0) < requestRevision) {
    appStore.set(
      expiredUserQuestionsAtom,
      withoutAgentQuestion(expired, subChatId, previous.toolUseId),
    )
  }
  return requestRevision
}

function publishLiveAgentInputs() {
  const live = new Map(snapshot.entries.map((entry) => [entry.requestRevision, entry]))
  for (const [requestRevision, change] of changes) {
    if (change.entry) live.set(requestRevision, change.entry)
    else live.delete(requestRevision)
  }

  const current = appStore.get(pendingUserQuestionsAtom)
  const byChat = new Map<string, LiveEntry & { parentChatId: string }>()
  for (const entry of live.values()) {
    const visible = current.get(entry.request.chatId)
    const visibleMatches =
      visible?.requestRevision === entry.requestRevision &&
      visible.toolUseId === entry.request.requestId
    const parentChatId = entry.parentChatId ?? (visibleMatches ? visible.parentChatId : undefined)
    if (
      parentChatId &&
      entry.requestRevision > (byChat.get(entry.request.chatId)?.requestRevision ?? 0)
    ) {
      byChat.set(entry.request.chatId, { ...entry, parentChatId })
    }
  }

  const pending = new Map(current)
  let changed = false
  for (const [subChatId, question] of current) {
    if (question.request && !byChat.has(subChatId)) {
      pending.delete(subChatId)
      changed = true
    }
  }
  for (const [subChatId, entry] of byChat) {
    if (pending.get(subChatId)?.requestRevision === entry.requestRevision) continue
    pending.set(subChatId, toPendingAgentInput(entry, { chatId: entry.parentChatId, subChatId }))
    changed = true
  }

  if (changed) appStore.set(pendingUserQuestionsAtom, pending)
  return changed ? pending : current
}

export function applyAgentInputSnapshot(next: AgentInputSnapshot) {
  if (
    !isRevision(next.revision) ||
    next.entries.some(
      ({ requestRevision }) =>
        !isRevision(requestRevision) || requestRevision === 0 || requestRevision > next.revision,
    )
  ) {
    return appStore.get(pendingUserQuestionsAtom)
  }
  for (const { request, requestRevision } of next.entries) {
    observeAgentInput(request.chatId, requestRevision)
  }
  if (next.revision < snapshot.revision) return appStore.get(pendingUserQuestionsAtom)
  snapshot = next
  for (const [requestRevision, change] of changes) {
    if (change.revision <= snapshot.revision) changes.delete(requestRevision)
  }
  return publishLiveAgentInputs()
}

export function settleAgentInput(requestRevision: number, revision: number): void {
  if (
    !isRevision(requestRevision) ||
    requestRevision === 0 ||
    !isRevision(revision) ||
    revision <=
      Math.max(snapshot.revision, requestRevision, changes.get(requestRevision)?.revision ?? 0)
  ) {
    return
  }
  changes.set(requestRevision, { revision })
  publishLiveAgentInputs()
}

export function handleAgentInputChunk(
  chunk: unknown,
  context: AgentInputTransportContext,
): boolean {
  if (!isAgentInputChunk(chunk)) return false
  if (chunk.request.chatId !== context.subChatId) return false
  const { request, requestRevision } = chunk

  if (chunk.type === "agent-input-request") {
    observeAgentInput(context.subChatId, requestRevision)
    if (requestRevision > snapshot.revision && !changes.has(requestRevision)) {
      changes.set(requestRevision, {
        revision: requestRevision,
        entry: { request, requestRevision, parentChatId: context.chatId },
      })
      publishLiveAgentInputs()
    } else {
      const index = snapshot.entries.findIndex(
        (entry) =>
          entry.requestRevision === requestRevision &&
          entry.request.chatId === context.subChatId &&
          entry.request.requestId === request.requestId &&
          entry.request.runId === request.runId &&
          entry.parentChatId === null,
      )
      if (index !== -1) {
        const entries = [...snapshot.entries]
        entries[index] = { ...entries[index], parentChatId: context.chatId }
        snapshot = { ...snapshot, entries }
        publishLiveAgentInputs()
      }
    }
    return true
  }

  const { event, revision } = chunk
  if (
    event.chatId !== context.subChatId ||
    event.requestId !== request.requestId ||
    event.runId !== request.runId
  ) {
    return false
  }
  if (event.status === "pending" || event.status === "submitting") return true

  const { subChatId } = context
  const latestRequest = observeAgentInput(subChatId, requestRevision)
  settleAgentInput(requestRevision, revision)
  if (requestRevision <= (latestTerminalByRequest.get(request.requestId) ?? 0)) return true
  latestTerminalByRequest.set(request.requestId, requestRevision)

  const expired = appStore.get(expiredUserQuestionsAtom)
  const results = appStore.get(askUserQuestionResultsAtom)
  if (event.status === "expired") {
    if (request.kind !== "permission" && requestRevision === latestRequest) {
      appStore.set(
        expiredUserQuestionsAtom,
        new Map(expired).set(subChatId, toPendingAgentInput(chunk, context)),
      )
    }
  } else if (expired.get(subChatId)?.requestRevision === requestRevision) {
    appStore.set(
      expiredUserQuestionsAtom,
      withoutAgentQuestion(expired, subChatId, request.requestId),
    )
  }

  if (event.response || event.message) {
    const questionTextById = new Map(request.questions.map((item) => [item.id, item.question]))
    appStore.set(
      askUserQuestionResultsAtom,
      new Map(results).set(
        request.requestId,
        event.response
          ? {
              answers: Object.fromEntries(
                Object.entries(event.response.answers).map(([questionId, values]) => [
                  questionTextById.get(questionId) ?? questionId,
                  values.join(", "),
                ]),
              ),
            }
          : event.message,
      ),
    )
  }

  return true
}
