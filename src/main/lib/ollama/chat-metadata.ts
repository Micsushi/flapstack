import { z } from "zod"
import {
  buildChatMetadataPrompt,
  parseGeneratedChatMetadata,
  singleTokenChatTitle,
  type ChatTitleStyle,
  type GeneratedChatMetadata,
} from "../../../shared/chat-metadata"
import { checkOllamaStatus } from "./detector"
import { requestOllamaJson } from "./request-json"

const responseSchema = z.object({
  response: z.string().max(64 * 1024),
  prompt_eval_count: z.unknown().optional(),
  eval_count: z.unknown().optional(),
})
const tokenCountSchema = z.number().int().nonnegative()

export type OllamaMetadataRequestTiming = {
  startedAtUnixMs: number
  finishedAtUnixMs: number
  inputTokens: number | null
  outputTokens: number | null
}

/** Never consumes the active chat provider's context or quota. */
export async function generateChatMetadataWithOllama(input: {
  userMessage: string
  titleStyle: ChatTitleStyle
  includeTags: boolean
  model?: string | null
  currentTitle?: string
  onRequestSettled?: (timing: OllamaMetadataRequestTiming) => void
}): Promise<GeneratedChatMetadata | null> {
  let startedAtUnixMs: number | undefined
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  try {
    const status = await checkOllamaStatus()
    if (!status.available) return null
    const model = input.model || status.recommendedModel || status.models[0]
    if (!model) return null
    if (input.onRequestSettled) startedAtUnixMs = Date.now()
    const data = responseSchema.safeParse(
      await requestOllamaJson("/api/generate", {
        timeoutMs: 30_000,
        maxBytes: 256 * 1024,
        body: {
          model,
          prompt: buildChatMetadataPrompt(input),
          format: "json",
          stream: false,
          options: { temperature: 0.2, num_predict: 180 },
        },
      }),
    )
    if (startedAtUnixMs !== undefined && data.success) {
      inputTokens = tokenCountSchema.safeParse(data.data.prompt_eval_count).data ?? null
      outputTokens = tokenCountSchema.safeParse(data.data.eval_count).data ?? null
    }
    const metadata = data.success
      ? parseGeneratedChatMetadata(data.data.response, input.titleStyle)
      : null
    if (!metadata || input.currentTitle) return metadata
    return { ...metadata, title: singleTokenChatTitle(input.userMessage) ?? metadata.title }
  } catch {
    // The caller retains its local fallback; never log message/model response contents.
    return null
  } finally {
    if (startedAtUnixMs !== undefined) {
      input.onRequestSettled?.({
        startedAtUnixMs,
        finishedAtUnixMs: Date.now(),
        inputTokens,
        outputTokens,
      })
    }
  }
}
