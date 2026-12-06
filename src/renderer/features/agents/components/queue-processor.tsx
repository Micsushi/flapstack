"use client"

import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { useMessageQueueStore } from "../stores/message-queue-store"
import { useStreamingStatusStore } from "../stores/streaming-status-store"
import { getAgentSubChatStore } from "../stores/sub-chat-store"
import { agentChatStore } from "../stores/agent-chat-store"
import { trackMessageSent } from "../../../lib/analytics"
import { appStore } from "../../../lib/jotai-store"
import { loadingSubChatsAtom, setLoading, clearLoading } from "../atoms"
import {
  buildQueuedMessageParts,
  MAX_QUEUE_SEND_ATTEMPTS,
  queueItemAfterFailure,
} from "../lib/queue-utils"
import { trpcClient } from "../../../lib/trpc"

const QUEUE_PROCESS_DELAY = 1000

export function QueueProcessor() {
  const timersRef = useRef<Map<string, NodeJS.Timeout>>(new Map())
  const checkoutBlockedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    let disposed = false
    const processQueue = async (subChatId: string) => {
      if (disposed) return
      const status = useStreamingStatusStore.getState().getStatus(subChatId)
      if (status !== "ready") {
        return
      }

      if (!useMessageQueueStore.getState().canAutoProcessQueue(subChatId)) {
        return
      }

      const chat = agentChatStore.get(subChatId)
      if (!chat) {
        return
      }

      const parentChatId = agentChatStore.getParentChatId(subChatId)
      if (!parentChatId) {
        scheduleProcessing(subChatId)
        return
      }
      let checkout
      try {
        checkout = await trpcClient.chats.resolveWorktreeStatus.query({ id: parentChatId })
      } catch (error) {
        if (disposed) return
        console.error("[QueueProcessor] Failed to verify queued-message checkout:", error)
        scheduleProcessing(subChatId)
        return
      }
      if (disposed || useStreamingStatusStore.getState().getStatus(subChatId) !== "ready") return
      if (
        agentChatStore.get(subChatId) !== chat ||
        agentChatStore.getParentChatId(subChatId) !== parentChatId
      ) {
        scheduleProcessing(subChatId)
        return
      }
      if (checkout.status === "unknown" || checkout.status === "replaced") {
        if (!checkoutBlockedRef.current.has(subChatId)) {
          checkoutBlockedRef.current.add(subChatId)
          toast.error(
            checkout.status === "replaced" ? "Checkout was replaced" : "Checkout unavailable",
            {
              description: checkout.error,
            },
          )
        }
        scheduleProcessing(subChatId)
        return
      }
      checkoutBlockedRef.current.delete(subChatId)

      const queueState = useMessageQueueStore.getState()
      if (!queueState.canAutoProcessQueue(subChatId)) {
        return
      }
      const nextItem = queueState.getNextItem(subChatId)
      if (!nextItem) {
        const nextRetryAt = queueState.queues[subChatId]
          ?.filter((item) => item.status === "pending" && item.nextRetryAt)
          .reduce<number | undefined>(
            (earliest, item) =>
              earliest === undefined ? item.nextRetryAt : Math.min(earliest, item.nextRetryAt!),
            undefined,
          )
        if (nextRetryAt) scheduleProcessing(subChatId, Math.max(0, nextRetryAt - Date.now()))
        return
      }

      if (!queueState.tryAcquireProcessing(subChatId)) return

      const item = useMessageQueueStore.getState().popItem(subChatId, nextItem.id)
      if (!item) {
        useMessageQueueStore.getState().releaseProcessing(subChatId)
        return
      }

      try {
        const parts = buildQueuedMessageParts(item)

        const subChatStore = getAgentSubChatStore(parentChatId)
        const subChatMeta = subChatStore.getState().allSubChats.find((sc) => sc.id === subChatId)
        const mode = subChatMeta?.mode || "write"

        trackMessageSent({
          workspaceId: subChatId,
          messageLength: item.message.length,
          mode,
        })

        subChatStore.getState().updateSubChatTimestamp(subChatId)

        setLoading(
          (fn) => appStore.set(loadingSubChatsAtom, fn(appStore.get(loadingSubChatsAtom))),
          subChatId,
          parentChatId,
        )

        await chat.sendMessage({ role: "user", parts })
      } catch (error) {
        console.error(`[QueueProcessor] Error processing queue:`, error)

        const failedItem = queueItemAfterFailure(item, error)
        useMessageQueueStore.getState().prependItem(subChatId, failedItem)

        clearLoading(
          (fn) => appStore.set(loadingSubChatsAtom, fn(appStore.get(loadingSubChatsAtom))),
          subChatId,
        )

        if (failedItem.status === "failed") {
          useMessageQueueStore.getState().holdQueue(subChatId)
          useStreamingStatusStore.getState().setStatus(subChatId, "ready")
          if (!disposed) {
            toast.error("Queued message paused after repeated failures", {
              description: failedItem.lastError,
            })
          }
        } else if (disposed) {
          useStreamingStatusStore.getState().setStatus(subChatId, "ready")
        } else {
          useStreamingStatusStore.getState().setStatus(subChatId, "error")
          toast.error(
            `Failed to send queued message. Retrying (${failedItem.attempts}/${MAX_QUEUE_SEND_ATTEMPTS}).`,
          )
          scheduleProcessing(
            subChatId,
            Math.max(0, (failedItem.nextRetryAt ?? Date.now()) - Date.now()),
          )
        }
      } finally {
        useMessageQueueStore.getState().releaseProcessing(subChatId)
        if (!disposed && useStreamingStatusStore.getState().getStatus(subChatId) !== "error") {
          setTimeout(checkAllQueues, 0)
        }
      }
    }

    const scheduleProcessing = (subChatId: string, delay = QUEUE_PROCESS_DELAY) => {
      if (disposed) return
      const existingTimer = timersRef.current.get(subChatId)
      if (existingTimer) {
        clearTimeout(existingTimer)
      }

      const timer = setTimeout(() => {
        if (disposed) return
        timersRef.current.delete(subChatId)
        if (useStreamingStatusStore.getState().getStatus(subChatId) === "error") {
          useStreamingStatusStore.getState().setStatus(subChatId, "ready")
        }
        void processQueue(subChatId).catch(() => {
          if (!disposed) console.warn("[QueueProcessor] Could not process the queued message.")
        })
      }, delay)

      timersRef.current.set(subChatId, timer)
    }

    function checkAllQueues() {
      if (disposed) return
      const queues = useMessageQueueStore.getState().queues

      for (const subChatId of Object.keys(queues)) {
        const queue = queues[subChatId]
        if (!queue || queue.length === 0) continue
        if (!useMessageQueueStore.getState().canAutoProcessQueue(subChatId)) continue

        const status = useStreamingStatusStore.getState().getStatus(subChatId)

        if (status === "ready") {
          scheduleProcessing(subChatId)
        }
      }
    }

    const unsubscribeQueue = useMessageQueueStore.subscribe(
      (state) => state.queues,
      () => checkAllQueues(),
    )
    const unsubscribeProcessing = useMessageQueueStore.subscribe(
      (state) => state.processingQueues,
      () => checkAllQueues(),
    )
    const unsubscribeHeldQueues = useMessageQueueStore.subscribe(
      (state) => state.heldQueues,
      () => checkAllQueues(),
    )

    const unsubscribeStatus = useStreamingStatusStore.subscribe(
      (state) => state.statuses,
      () => checkAllQueues(),
    )

    checkAllQueues()

    return () => {
      disposed = true
      unsubscribeQueue()
      unsubscribeHeldQueues()
      unsubscribeProcessing()
      unsubscribeStatus()

      for (const timer of timersRef.current.values()) {
        clearTimeout(timer)
      }
      timersRef.current.clear()
    }
  }, [])

  return null
}
