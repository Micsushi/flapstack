import type { ChatTransport, UIMessage } from "ai"
import { toast } from "sonner"
import {
  agentsLoginModalOpenAtom,
  autoOfflineModeAtom,
  claudeLoginModalConfigAtom,
  enableTasksAtom,
  historyEnabledAtom,
  selectedOllamaModelAtom,
  sessionInfoAtom,
  showOfflineModeFeaturesAtom,
} from "../../../lib/atoms"
import { appStore } from "../../../lib/jotai-store"
import { trpcClient } from "../../../lib/trpc"
import {
  compactingSubChatsAtom,
  claudeModelForLaunch,
  pendingAuthRetryMessageAtom,
  subChatModelIdAtomFamily,
  subChatClaudeEffortAtomFamily,
  subChatReasoningEnabledAtomFamily,
} from "../atoms"
import { getAgentSubChatStore } from "../stores/sub-chat-store"
import type { AgentMessageMetadata } from "../ui/agent-message-usage"
import { handleAgentInputChunk } from "./agent-input-transport"
import { copyProviderErrorDetails } from "./error-toast"
import type { ChatMode } from "../../../../shared/chat-mode"
import { createDirectRuntimeStream } from "./direct-runtime-chat-transport"
import { resolveAgentHotlineEnabled } from "../../../../shared/agent-hotline"
import { serializePromptParts } from "../../../../shared/prompt-serialization"
import { createStreamChunkBatcher } from "../../../lib/stream-chunk-batcher"
import {
  clearProjectVaultGraphSelection,
  readProjectVaultGraphSelection,
} from "../../project-vault/pending-graph-context"

function openClaudeLoginModal() {
  appStore.set(claudeLoginModalConfigAtom, {
    hideCustomModelSettingsLink: true,
    autoStartAuth: true,
  })
  appStore.set(agentsLoginModalOpenAtom, true)
}

const ERROR_TOAST_CONFIG: Record<string, { title: string; description: string }> = {
  AUTH_FAILED_SDK: {
    title: "Not logged in",
    description: "Start Claude Code authentication from Flapstack, then retry.",
  },
  INVALID_API_KEY_SDK: {
    title: "Invalid API key",
    description: "Your Claude API key is invalid. Check your CLI configuration.",
  },
  INVALID_API_KEY: {
    title: "Invalid API key",
    description: "Your Claude API key is invalid. Check your CLI configuration.",
  },
  RATE_LIMIT_SDK: {
    title: "Provider rate limit",
    description: "Check the provider's retry or account-limit details before retrying.",
  },
  RATE_LIMIT: {
    title: "Provider rate limit",
    description: "Check the provider's retry or account-limit details before retrying.",
  },
  USAGE_LIMIT: {
    title: "Usage limit reached",
    description: "The provider reports a usage limit. Check account usage and reset details.",
  },
  OVERLOADED_SDK: {
    title: "Claude is busy",
    description: "The service is overloaded. Please try again in a few moments.",
  },
  PROCESS_CRASH: {
    title: "Claude crashed",
    description:
      "The Claude process exited unexpectedly. Try sending your message again or rollback.",
  },
  SESSION_EXPIRED: {
    title: "Session expired",
    description: "Your previous chat session expired. Send your message again to start fresh.",
  },
  EXECUTABLE_NOT_FOUND: {
    title: "Claude CLI not found",
    description: "Install Claude Code CLI: npm install -g @anthropic-ai/claude-code",
  },
  NETWORK_ERROR: {
    title: "Network error",
    description: "Check your internet connection and try again.",
  },
  AUTH_FAILURE: {
    title: "Authentication failed",
    description: "Your session may have expired. Try logging in again.",
  },
  USAGE_POLICY_VIOLATION: {
    title: "Anthropic API hiccup",
    description: "The request was rejected by Anthropic's servers. Please try again shortly.",
  },
}

type UIMessageChunk = any

type IPCChatTransportConfig = {
  chatId: string
  subChatId: string
  cwd: string
  projectPath?: string
  projectId?: string
  mode: ChatMode
  model?: string
}

type ImageAttachment = {
  base64Data: string
  mediaType: string
  filename?: string
}

export class IPCChatTransport implements ChatTransport<UIMessage> {
  constructor(private config: IPCChatTransportConfig) {}

  async sendMessages(options: {
    messages: UIMessage[]
    abortSignal?: AbortSignal
  }): Promise<ReadableStream<UIMessageChunk>> {
    const submittedAtMs = Date.now()
    const lastUser = [...options.messages].reverse().find((m) => m.role === "user")
    const prompt = this.extractText(lastUser)
    const images = this.extractImages(lastUser)

    const lastAssistant = [...options.messages].reverse().find((m) => m.role === "assistant")
    const metadata = lastAssistant?.metadata as AgentMessageMetadata | undefined
    const sessionId = metadata?.sessionId

    const reasoningOutputEnabled = appStore.get(
      subChatReasoningEnabledAtomFamily(this.config.subChatId),
    )
    const historyEnabled = appStore.get(historyEnabledAtom)
    const enableTasks = appStore.get(enableTasksAtom)

    const selectedModelId = appStore.get(subChatModelIdAtomFamily(this.config.subChatId))
    const modelString = claudeModelForLaunch(selectedModelId)
    const claudeEffort = appStore.get(subChatClaudeEffortAtomFamily(this.config.subChatId))

    const selectedOllamaModel = appStore.get(selectedOllamaModelAtom)
    const showOfflineFeatures = appStore.get(showOfflineModeFeaturesAtom)
    const autoOfflineMode = appStore.get(autoOfflineModeAtom)
    const offlineModeEnabled = showOfflineFeatures && autoOfflineMode

    const currentMode =
      getAgentSubChatStore(this.config.chatId)
        .getState()
        .allSubChats.find((subChat) => subChat.id === this.config.subChatId)?.mode ||
      this.config.mode
    const vaultContextGraphSelection = readProjectVaultGraphSelection(this.config.projectId)

    const directStream = await createDirectRuntimeStream({
      submittedAtMs,
      chatId: this.config.chatId,
      subChatId: this.config.subChatId,
      harness: "claude-code",
      prompt,
      ...(typeof lastUser?.id === "string" ? { promptMessageId: lastUser.id } : {}),
      model: modelString,
      mode: currentMode,
      reasoningEffort: claudeEffort,
      reasoningEnabled: reasoningOutputEnabled,
      images,
      hotlineEnabled: resolveAgentHotlineEnabled(options.messages),
      ...(vaultContextGraphSelection ? { vaultContextGraphSelection } : {}),
      abortSignal: options.abortSignal,
    })
    if (directStream) {
      clearProjectVaultGraphSelection(this.config.projectId)
      return directStream
    }

    return new ReadableStream({
      start: (controller) => {
        const chunks = createStreamChunkBatcher<UIMessageChunk>({
          deliver: (batch) => {
            for (const chunk of batch) controller.enqueue(chunk)
          },
        })
        const sub = trpcClient.claude.compatibilityChat.subscribe(
          {
            submittedAtMs,
            subChatId: this.config.subChatId,
            chatId: this.config.chatId,
            prompt,
            ...(typeof lastUser?.id === "string" ? { promptMessageId: lastUser.id } : {}),
            cwd: this.config.cwd,
            projectPath: this.config.projectPath,
            mode: currentMode,
            sessionId,
            reasoningEnabled: reasoningOutputEnabled,
            effort: claudeEffort,
            ...(modelString && { model: modelString }),
            ...(selectedOllamaModel && { selectedOllamaModel }),
            historyEnabled,
            offlineModeEnabled,
            enableTasks,
            ...(images.length > 0 && { images }),
            ...(vaultContextGraphSelection ? { vaultContextGraphSelection } : {}),
          },
          {
            onData: (chunk: UIMessageChunk) => {
              handleAgentInputChunk(chunk, {
                chatId: this.config.chatId,
                subChatId: this.config.subChatId,
              })

              if (
                (chunk.type === "tool-input-start" && chunk.toolName === "Compact") ||
                (chunk.type === "tool-input-available" && chunk.toolName === "Compact")
              ) {
                const compacting = appStore.get(compactingSubChatsAtom)
                const newCompacting = new Set(compacting)
                newCompacting.add(this.config.subChatId)
                appStore.set(compactingSubChatsAtom, newCompacting)
              }
              if (
                (chunk.type === "tool-output-available" &&
                  chunk.toolCallId?.startsWith("compact-")) ||
                (chunk.type === "tool-output-error" && chunk.toolCallId?.startsWith("compact-"))
              ) {
                const compacting = appStore.get(compactingSubChatsAtom)
                const newCompacting = new Set(compacting)
                newCompacting.delete(this.config.subChatId)
                appStore.set(compactingSubChatsAtom, newCompacting)
              }

              if (chunk.type === "session-init") {
                appStore.set(sessionInfoAtom, {
                  tools: chunk.tools,
                  mcpServers: chunk.mcpServers,
                  plugins: chunk.plugins,
                  skills: chunk.skills,
                })
              }

              if (chunk.type === "auth-error") {
                appStore.set(pendingAuthRetryMessageAtom, {
                  subChatId: this.config.subChatId,
                  provider: "claude-code",
                  prompt,
                  ...(images.length > 0 ? { images } : {}),
                  readyToRetry: false,
                })
                toast.error("Claude Code authentication required", {
                  description:
                    "Flapstack uses your local Claude Code credentials. Start Claude login, then retry this message.",
                  duration: 12000,
                  action: {
                    label: "Connect",
                    onClick: openClaudeLoginModal,
                  },
                })
                chunks.cancel()
                controller.error(new Error("Authentication required"))
                return
              }

              if (chunk.type === "retry-notification") {
                toast.info("Retrying request", {
                  description: chunk.message || "Request was unsuccessful, trying again...",
                  duration: 4000,
                })
                return
              }

              if (chunk.type === "error") {
                const category = chunk.debugInfo?.category || "UNKNOWN"

                console.error(`[SDK ERROR] ========================================`)
                console.error(`[SDK ERROR] Category: ${category}`)
                console.error(`[SDK ERROR] Error text: ${chunk.errorText}`)
                console.error(`[SDK ERROR] Chat ID: ${this.config.chatId}`)
                console.error(`[SDK ERROR] SubChat ID: ${this.config.subChatId}`)
                console.error(`[SDK ERROR] CWD: ${this.config.cwd}`)
                console.error(`[SDK ERROR] Mode: ${currentMode}`)
                if (chunk.debugInfo) {
                  console.error(`[SDK ERROR] Debug info:`, JSON.stringify(chunk.debugInfo, null, 2))
                }
                console.error(`[SDK ERROR] Full chunk:`, JSON.stringify(chunk, null, 2))
                console.error(`[SDK ERROR] ========================================`)

                const errorDetails = [
                  `Error: ${chunk.errorText || "Unknown error"}`,
                  `Category: ${category}`,
                  `Chat ID: ${this.config.chatId}`,
                  `SubChat ID: ${this.config.subChatId}`,
                  `CWD: ${this.config.cwd}`,
                  `Mode: ${currentMode}`,
                  `Timestamp: ${new Date().toISOString()}`,
                  chunk.debugInfo
                    ? `Debug Info: ${JSON.stringify(chunk.debugInfo, null, 2)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join("\n")

                const config = ERROR_TOAST_CONFIG[category]
                const title = config?.title || "Claude error"
                const preferOriginalError =
                  category === "AUTH_FAILURE" ||
                  category === "INVALID_API_KEY_SDK" ||
                  category === "INVALID_API_KEY"
                const rawDescription = preferOriginalError
                  ? chunk.errorText || config?.description || "An unexpected error occurred"
                  : config?.description || chunk.errorText || "An unexpected error occurred"
                const description =
                  rawDescription.length > 300
                    ? rawDescription.slice(0, 300) + "..."
                    : rawDescription

                toast.error(title, {
                  description,
                  duration: 12000,
                  action: {
                    label: "Copy Error",
                    onClick: () => copyProviderErrorDetails(errorDetails),
                  },
                })
              }

              try {
                chunks.push(chunk)
              } catch {}

              if (chunk.type === "finish") {
                try {
                  controller.close()
                } catch {}
              }
            },
            onError: (err: Error) => {
              chunks.cancel()
              controller.error(err)
            },
            onComplete: () => {
              chunks.flush()
              try {
                controller.close()
              } catch {}
            },
          },
        )
        clearProjectVaultGraphSelection(this.config.projectId)

        options.abortSignal?.addEventListener("abort", () => {
          chunks.cancel()
          sub.unsubscribe()
          try {
            controller.close()
          } catch {}
        })
      },
    })
  }

  async reconnectToStream(): Promise<ReadableStream<UIMessageChunk> | null> {
    return null
  }

  private extractText(msg: UIMessage | undefined): string {
    return serializePromptParts(msg?.parts)
  }

  private extractImages(msg: UIMessage | undefined): ImageAttachment[] {
    if (!msg || !msg.parts) return []

    const images: ImageAttachment[] = []

    for (const part of msg.parts) {
      if (part.type === "data-image" && (part as any).data) {
        const data = (part as any).data
        if (data.base64Data && data.mediaType) {
          images.push({
            base64Data: data.base64Data,
            mediaType: data.mediaType,
            filename: data.filename,
          })
        }
      }
    }

    return images
  }
}
