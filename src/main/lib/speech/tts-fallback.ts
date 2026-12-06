import type { TtsAdapter, TtsInput, TtsResult } from "./types"

export type TtsFallbackOptions = {
  shouldContinue?: () => boolean
}

export async function speakWithTtsFallback(
  adapter: TtsAdapter,
  nativeAdapter: TtsAdapter,
  input: TtsInput,
  options: TtsFallbackOptions = {},
): Promise<TtsResult> {
  assertSpeechActive(options)
  try {
    const result = await adapter.speak(input)
    assertSpeechActive(options)
    return result
  } catch (error) {
    assertSpeechActive(options)
    if (adapter.id === nativeAdapter.id) throw error
    const availability = await nativeAdapter.isAvailable()
    assertSpeechActive(options)
    if (!availability.available) throw error

    const result = await nativeAdapter.speak({ ...input, voiceId: null })
    assertSpeechActive(options)
    return result
  }
}

function assertSpeechActive(options: TtsFallbackOptions) {
  if (options.shouldContinue?.() === false) {
    throw new Error("Speech request was cancelled.")
  }
}
