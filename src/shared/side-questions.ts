import { z } from "zod"

export const sideQuestionQuoteLimit = 16_384

export const sideQuestionMessageSchema = z
  .object({
    id: z.string().min(1).max(200),
    role: z.enum(["user", "assistant"]),
    text: z.string().max(24_000),
  })
  .strict()
export const askSideQuestionSchema = z
  .object({
    subChatId: z.string().min(1).max(200),
    requestId: z.string().uuid(),
    threadId: z.string().uuid().optional(),
    question: z.string().trim().min(1).max(12_000),
    quote: z
      .string()
      .max(sideQuestionQuoteLimit)
      .refine((text) => text.trim().length > 0)
      .optional(),
    provider: z.enum(["codex", "claude", "ollama"]).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    visibleContextTruncated: z.boolean().optional(),
    visibleMessages: z.array(sideQuestionMessageSchema).max(100).optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.visibleMessages?.reduce((n, message) => n + message.text.length, 0) ?? 0) <= 120_000,
    "Visible context is too long",
  )
export type AskSideQuestion = z.infer<typeof askSideQuestionSchema>
export type SideQuestionMessage = z.infer<typeof sideQuestionMessageSchema>
export const sideQuestionSchema = z.object({
  id: z.string().uuid(),
  subChatId: z.string(),
  threadId: z.string().uuid(),
  question: z.string(),
  quote: z.string().optional(),
  answer: z.string(),
  status: z.enum(["running", "completed", "failed", "cancelled"]),
  error: z.string().nullable(),
  provider: z.enum(["codex", "claude", "ollama"]),
  model: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  promotedChatId: z.string().nullable(),
})
export type SideQuestion = z.infer<typeof sideQuestionSchema>
