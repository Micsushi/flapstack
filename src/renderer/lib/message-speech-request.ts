export type MessageSpeechRequestInput = {
  text: string
  chatId?: string
  subChatId?: string
  messageId?: string
}

export function buildMessageSpeechRequest({
  text,
  chatId,
  subChatId,
  messageId,
}: MessageSpeechRequestInput) {
  return {
    text,
    rate: 1,
    ...(chatId ? { chatId } : {}),
    ...(subChatId ? { subChatId } : {}),
    ...(messageId ? { messageId } : {}),
  }
}
