import { useEffect, useState } from "react"
import { useSetAtom } from "jotai"
import { Copy, Download, FolderOpen, Play, Plus, Square, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { trpc } from "../../../lib/trpc"
import { recordAppAction } from "../../../lib/app-action-history"
import { playManagedSpeech, stopManagedSpeech } from "../../../lib/speech-playback"
import { agentsSettingsDialogActiveTabAtom, agentsSettingsDialogOpenAtom } from "../../../lib/atoms"
import { desktopViewAtom } from "../../../features/agents/atoms"
import {
  captureVoiceHistoryInsertTarget,
  insertVoiceHistoryIntoTarget,
} from "../../../lib/voice-history-insert"

function VoiceQueryStatus({
  label,
  isLoading,
  isError,
  isFetching,
  onRetry,
}: {
  label: string
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  onRetry: () => void
}) {
  if (isLoading && !isError) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading {label}…
      </p>
    )
  }
  if (!isError) return null
  return (
    <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
      <span>Could not load {label}. Existing values remain visible until it succeeds.</span>
      <button
        type="button"
        className="font-medium underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={isFetching}
        onClick={onRetry}
      >
        {isFetching ? "Retrying…" : "Retry"}
      </button>
    </div>
  )
}

export function AgentsVoiceTab() {
  const setSettingsOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const setActiveSettingsTab = useSetAtom(agentsSettingsDialogActiveTabAtom)
  const utils = trpc.useUtils()
  const {
    data: settings,
    isLoading: settingsLoading,
    isError: settingsError,
    isFetching: settingsFetching,
    refetch: refetchSettings,
  } = trpc.speech.getSettings.useQuery(undefined, {
    placeholderData: (previous) => previous,
  })
  const {
    data: adapters,
    isLoading: adaptersLoading,
    isError: adaptersError,
    isFetching: adaptersFetching,
    refetch: refetchAdapters,
  } = trpc.speech.listAdapters.useQuery(undefined, {
    placeholderData: (previous) => previous,
  })
  const voicesQuery = trpc.speech.listVoices.useQuery()
  const sttModelsQuery = trpc.speech.listSttModels.useQuery()
  const openAIKeyQuery = trpc.voice.hasOpenAIKey.useQuery()
  const voices = voicesQuery.data
  const sttModels = sttModelsQuery.data
  const openAIKeyStatus = openAIKeyQuery.data
  const updateSettings = trpc.speech.updateSettings.useMutation({
    onError: (error) =>
      toast.error("Could not update Voice settings", { description: error.message }),
    onSuccess: async () => {
      await utils.speech.getSettings.invalidate()
      await utils.speech.listAdapters.invalidate()
      await utils.speech.listVoices.invalidate()
      await utils.speech.getSttModelStatus.invalidate()
    },
  })
  const speak = trpc.speech.speak.useMutation()
  const stopSpeaking = trpc.speech.stopSpeaking.useMutation()
  const [previewText, setPreviewText] = useState("Flapstack voice output is ready.")
  const [historySearch, setHistorySearch] = useState("")
  const {
    data: history,
    isLoading: historyLoading,
    isError: historyError,
    isFetching: historyFetching,
    refetch: refetchHistory,
  } = trpc.speech.searchHistory.useQuery(
    { query: historySearch },
    { placeholderData: (previous) => previous },
  )
  const deleteHistory = trpc.speech.deleteHistoryEntry.useMutation({
    onSuccess: async (result) => {
      if (!result.deleted) {
        toast.error("Voice history entry no longer exists")
        return
      }
      await utils.speech.searchHistory.invalidate()
      toast.success("Voice history entry deleted")
    },
    onError: (error) =>
      toast.error("Could not delete voice history", { description: error.message }),
  })
  const revealHistory = trpc.speech.revealHistoryAudio.useMutation({
    onError: (error) =>
      toast.error("Could not reveal voice recording", { description: error.message }),
  })

  useEffect(() => {
    if (!settings) return
    setPreviewText((current) => current || "Flapstack voice output is ready.")
  }, [settings])

  if (!settings || !adapters) {
    return (
      <div className="space-y-2 p-6">
        <VoiceQueryStatus
          label="voice settings"
          isLoading={settingsLoading}
          isError={settingsError}
          isFetching={settingsFetching}
          onRetry={() => void refetchSettings()}
        />
        <VoiceQueryStatus
          label="voice adapters"
          isLoading={adaptersLoading}
          isError={adaptersError}
          isFetching={adaptersFetching}
          onRetry={() => void refetchAdapters()}
        />
      </div>
    )
  }

  const update = (patch: Partial<typeof settings>) => {
    if (patch.rate !== undefined || patch.voiceId !== undefined || patch.ttsAdapterId !== undefined)
      stopManagedSpeech()
    updateSettings.mutate(patch)
  }
  const updateAudioStorage = (
    patch: Pick<
      Partial<typeof settings>,
      "prepareReplyAudio" | "unplayedAudioRetentionDays" | "replyReadMode"
    >,
  ) => {
    const previous = Object.fromEntries(
      Object.keys(patch).map((key) => [key, settings[key as keyof typeof settings]]),
    )
    updateSettings.mutate(patch, {
      onSuccess: () =>
        recordAppAction({
          label: "Reply audio settings",
          undo: () => updateSettings.mutateAsync(previous),
          redo: () => updateSettings.mutateAsync(patch),
        }),
    })
  }
  const selectedTtsAvailability = adapters.availability.tts?.[settings.ttsAdapterId]
  const selectedSttAvailability = adapters.availability.stt?.[settings.sttAdapterId]

  return (
    <div
      className="p-6 space-y-6"
      data-dev-carryover-surface="voice"
      data-stt-adapter={settings.sttAdapterId}
      data-tts-adapter={settings.ttsAdapterId}
      data-history-count={history?.length ?? 0}
    >
      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold text-foreground">Voice</h3>
        <p className="text-xs text-muted-foreground">
          Dictation and read-aloud use local adapters first when available.
        </p>
      </div>
      <VoiceQueryStatus
        label="voice settings"
        isLoading={settingsLoading}
        isError={settingsError}
        isFetching={settingsFetching}
        onRetry={() => void refetchSettings()}
      />
      <VoiceQueryStatus
        label="voice adapters"
        isLoading={adaptersLoading}
        isError={adaptersError}
        isFetching={adaptersFetching}
        onRetry={() => void refetchAdapters()}
      />
      <VoiceQueryStatus
        label="voice catalog"
        isLoading={voicesQuery.isLoading}
        isError={Boolean(voicesQuery.error)}
        isFetching={voicesQuery.isFetching}
        onRetry={() => void voicesQuery.refetch()}
      />
      <VoiceQueryStatus
        label="speech model catalog"
        isLoading={sttModelsQuery.isLoading}
        isError={Boolean(sttModelsQuery.error)}
        isFetching={sttModelsQuery.isFetching}
        onRetry={() => void sttModelsQuery.refetch()}
      />
      <VoiceQueryStatus
        label="OpenAI key status"
        isLoading={openAIKeyQuery.isLoading}
        isError={Boolean(openAIKeyQuery.error)}
        isFetching={openAIKeyQuery.isFetching}
        onRetry={() => void openAIKeyQuery.refetch()}
      />

      <section className="space-y-3">
        <h4 className="text-xs font-medium uppercase tracking-normal text-muted-foreground">
          Speech to text
        </h4>
        <select
          aria-label="Transcription engine"
          data-dev-voice-control="stt-adapter"
          value={settings.sttAdapterId}
          onChange={(event) => update({ sttAdapterId: event.target.value })}
          className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
        >
          {adapters.stt.map((adapter) => (
            <option
              key={adapter.id}
              value={adapter.id}
              disabled={adapter.kind === "cloud" && !settings.cloudTranscriptionEnabled}
            >
              {adapter.label}
            </option>
          ))}
        </select>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.cloudTranscriptionEnabled}
            disabled={updateSettings.isPending}
            onChange={(event) => update({ cloudTranscriptionEnabled: event.target.checked })}
          />
          <span>Allow cloud transcription when I select OpenAI Whisper</span>
        </label>
        <p className="text-xs text-muted-foreground">
          Cloud selection sends each recording to OpenAI with your configured API key. Provider
          retention terms apply. Flapstack keeps the transcript in Voice History, not the recording.
          Local errors never trigger an automatic upload. Turn this off to stop active cloud
          requests and return to local dictation.
        </p>
        <StatusLine
          available={selectedSttAvailability?.available}
          text={selectedSttAvailability?.reason || "Selected STT adapter is available."}
        />
        <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3">
          <div>
            <p className="text-sm text-foreground">OpenAI transcription API key</p>
            <p className="text-xs text-muted-foreground">
              {openAIKeyQuery.error
                ? "Key status unavailable. Retry the OpenAI key status read above."
                : openAIKeyStatus?.hasKey
                  ? "A credential is available for OpenAI Whisper. Manage it in API Providers; stored plaintext is never shown here."
                  : "Optional for OpenAI Whisper. Add a write-only credential in API Providers, or use a local speech adapter."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveSettingsTab("api-providers")}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm hover:bg-accent"
          >
            Manage secure credentials
          </button>
        </div>
        {settings.sttAdapterId === "local-parakeet" && (
          <>
            <div className="space-y-1.5 rounded-md border border-border bg-muted/30 p-3">
              <p className="text-sm text-foreground">
                {sttModels?.find((model) => model.id === "parakeet-unified-en-q8")?.label}
              </p>
              <p className="text-xs text-muted-foreground">
                English live transcription. Committed words stay stable; the tentative ending may
                revise while you speak. Model license: NVIDIA Open Model License.
              </p>
            </div>
            <WhisperModelStatus
              model={sttModels?.find((model) => model.id === "parakeet-unified-en-q8")}
              engineName="Parakeet streaming sidecar"
              binaryReady={Boolean(
                selectedSttAvailability && selectedSttAvailability.missingDependency !== "engine",
              )}
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={settings.retainDictationAudio}
                onChange={(event) => update({ retainDictationAudio: event.target.checked })}
              />
              Keep original dictation recordings in local history
            </label>
            <label className="space-y-1.5 block">
              <span className="text-sm text-foreground">Unload idle model</span>
              <select
                value={settings.sttModelUnloadMinutes}
                onChange={(event) => update({ sttModelUnloadMinutes: Number(event.target.value) })}
                className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
              >
                {[1, 5, 15, 30, 60].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    After {minutes} minutes
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {settings.sttAdapterId === "local-whisper" && (
          <>
            <label className="space-y-1.5 block">
              <span className="text-sm text-foreground">Whisper model</span>
              <select
                value={settings.whisperModelId}
                onChange={(event) =>
                  update({
                    whisperModelId: event.target.value as typeof settings.whisperModelId,
                  })
                }
                className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
              >
                {sttModels?.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label} ({Math.round(model.sizeBytes / 1024 / 1024)} MB)
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">
                Models download once and stay on this device. Changing models keeps earlier
                downloads.
              </span>
            </label>
            <label className="space-y-1.5 block">
              <span className="text-sm text-foreground">whisper.cpp binary path</span>
              <input
                value={settings.whisperCppBinPath || ""}
                onChange={(event) => update({ whisperCppBinPath: event.target.value || null })}
                placeholder="Path to whisper-cli (optional)"
                className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
              />
              <span className="text-xs text-muted-foreground">
                Packaged builds use the bundled engine. Set this only to override it in development.
              </span>
            </label>
            <WhisperModelStatus
              model={sttModels?.find((model) => model.id === settings.whisperModelId)}
              binaryReady={Boolean(
                selectedSttAvailability && selectedSttAvailability.missingDependency !== "engine",
              )}
            />
          </>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.preferOffline}
            onChange={(event) => update({ preferOffline: event.target.checked })}
          />
          Prefer offline adapters
        </label>
      </section>

      <section className="space-y-3">
        <h4 className="text-xs font-medium uppercase tracking-normal text-muted-foreground">
          Voice history
        </h4>
        <input
          data-dev-voice-control="history-search"
          value={historySearch}
          onChange={(event) => setHistorySearch(event.target.value)}
          placeholder="Search dictated or spoken text"
          className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
        />
        <VoiceQueryStatus
          label="voice history"
          isLoading={historyLoading}
          isError={historyError}
          isFetching={historyFetching}
          onRetry={() => void refetchHistory()}
        />
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-border p-2">
          {historyLoading && !history ? null : historyError && !history ? null : history?.length ? (
            history.map((entry) => (
              <div
                key={entry.id}
                data-dev-voice-history-id={entry.id}
                data-dev-voice-history-kind={entry.kind}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent"
              >
                <span className="w-20 shrink-0 text-muted-foreground">
                  {entry.kind === "transcription" ? "Dictation" : "Speech"}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.text}</span>
                <span className="hidden max-w-40 truncate text-muted-foreground xl:inline">
                  {entry.originLabel || entry.modelId || entry.adapterId}
                </span>
                {entry.audioPath && (
                  <button
                    data-dev-voice-action="play-history"
                    type="button"
                    className="text-emerald-600 hover:text-emerald-700"
                    title="Play recording"
                    onClick={() => {
                      const playRecording = async () => {
                        const result = await utils.speech.getHistoryAudio.fetch({ id: entry.id })
                        const synthesizedRate =
                          entry.kind === "speech" && result.artifact.rate
                            ? result.artifact.rate / 1_000
                            : 1
                        await playManagedSpeech(result, {
                          rate: settings.rate / synthesizedRate,
                        })
                      }
                      void playRecording().catch((error) => {
                        toast.error("Could not play voice history", {
                          description: error instanceof Error ? error.message : String(error),
                        })
                      })
                    }}
                  >
                    <Play className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  data-dev-voice-action="copy-history"
                  type="button"
                  title="Copy transcript"
                  onClick={() => {
                    const copyTranscript = async () => {
                      await window.desktopApi.clipboardWrite(entry.text)
                      toast.success("Copied voice transcript")
                    }
                    void copyTranscript().catch((error) => {
                      toast.error("Could not copy voice transcript", {
                        description: error instanceof Error ? error.message : String(error),
                      })
                    })
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                {entry.kind === "transcription" && (
                  <button
                    data-dev-voice-action="insert-history"
                    type="button"
                    title="Insert into active chat input"
                    onClick={() => {
                      const target = captureVoiceHistoryInsertTarget()
                      setSettingsOpen(false)
                      setDesktopView(null)
                      const insertTranscript = async () => {
                        if (target && insertVoiceHistoryIntoTarget(target, entry.text)) {
                          toast.success("Inserted voice transcript")
                          return
                        }
                        await window.desktopApi.clipboardWrite(entry.text)
                        toast.warning("Draft target is unavailable; transcript copied instead")
                      }
                      window.setTimeout(() => {
                        void insertTranscript().catch(() => {
                          toast.error("Draft target is unavailable; transcript remains in history")
                        })
                      }, 0)
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                )}
                {entry.audioPath && (
                  <button
                    data-dev-voice-action="reveal-history"
                    type="button"
                    title="Reveal recording"
                    onClick={() => revealHistory.mutate({ id: entry.id })}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  data-dev-voice-action="delete-history"
                  type="button"
                  title="Delete history entry"
                  className="text-destructive"
                  onClick={() => {
                    if (window.confirm("Delete this voice history entry and its recording?"))
                      deleteHistory.mutate({ id: entry.id })
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          ) : (
            <p className="px-2 py-3 text-xs text-muted-foreground">No matching voice history.</p>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h4 className="text-xs font-medium uppercase tracking-normal text-muted-foreground">
          Text to speech
        </h4>
        <label className="space-y-1.5 block">
          <span className="text-sm text-foreground">Reply read-back</span>
          <select
            value={settings.replyReadMode}
            disabled={updateSettings.isPending}
            onChange={(event) =>
              updateAudioStorage({
                replyReadMode: event.target.value === "whole" ? "whole" : "summary",
              })
            }
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
          >
            <option value="whole">Read whole reply</option>
            <option value="summary">Read summary</option>
          </select>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.prepareReplyAudio ?? true}
            disabled={updateSettings.isPending}
            onChange={(event) => updateAudioStorage({ prepareReplyAudio: event.target.checked })}
          />
          Prepare audio when a reply finishes, without playing it
        </label>
        <label className="space-y-1.5 block">
          <span className="text-sm text-foreground">Delete unplayed reply audio</span>
          <select
            value={settings.unplayedAudioRetentionDays ?? 0}
            disabled={updateSettings.isPending}
            onChange={(event) =>
              updateAudioStorage({
                unplayedAudioRetentionDays: Number(event.target.value) as 0 | 1 | 7 | 30,
              })
            }
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
          >
            <option value={0}>Never automatically</option>
            <option value={1}>After 1 day</option>
            <option value={7}>After 7 days</option>
            <option value={30}>After 30 days</option>
          </select>
          <span className="text-xs text-muted-foreground">
            Played audio stays in Voice history. Deleted audio can be generated again from the
            message.
          </span>
        </label>
        <select
          aria-label="Speech engine"
          data-dev-voice-control="tts-adapter"
          value={settings.ttsAdapterId}
          onChange={(event) => {
            const ttsAdapterId = event.target.value
            update({
              ttsAdapterId,
              voiceId: settings.voiceByTtsAdapterId[ttsAdapterId] ?? null,
            })
          }}
          className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
        >
          {adapters.tts.map((adapter) => (
            <option key={adapter.id} value={adapter.id}>
              {adapter.label}
            </option>
          ))}
        </select>
        <StatusLine
          available={selectedTtsAvailability?.available}
          text={selectedTtsAvailability?.reason || "Selected TTS adapter is available."}
        />

        <select
          data-dev-voice-control="voice"
          value={voices?.resolvedVoiceId || ""}
          disabled={voicesQuery.isLoading || Boolean(voicesQuery.error)}
          onChange={(event) => {
            const voiceId = event.target.value || null
            update({
              voiceId,
              voiceByTtsAdapterId: {
                ...settings.voiceByTtsAdapterId,
                [settings.ttsAdapterId]: voiceId,
              },
            })
          }}
          className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm"
        >
          <option value="">Default voice</option>
          {(voices?.voices || []).map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {voices?.invalidVoiceId
            ? `Saved voice “${voices.invalidVoiceId}” is unavailable; the default voice is active.`
            : "Voice choice is remembered separately for each TTS provider."}
        </span>

        <label className="space-y-1.5 block">
          <span className="text-sm text-foreground">Rate: {settings.rate.toFixed(1)}x</span>
          <input
            data-dev-voice-control="rate"
            type="range"
            min="0.5"
            max="2"
            step="0.1"
            value={settings.rate}
            onChange={(event) => update({ rate: Number(event.target.value) })}
            className="w-full"
          />
        </label>

        <div className="flex gap-2">
          <input
            data-dev-voice-control="preview-text"
            value={previewText}
            onChange={(event) => setPreviewText(event.target.value)}
            className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm"
          />
          <button
            data-dev-voice-action="preview"
            type="button"
            onClick={() => {
              const previewVoice = async () => {
                stopManagedSpeech()
                const result = await speak.mutateAsync({ text: previewText, rate: 1 })
                if (result.skipped) return
                await playManagedSpeech(result, { rate: settings.rate })
              }
              void previewVoice().catch((error) => {
                if (
                  (error instanceof DOMException && error.name === "AbortError") ||
                  (error instanceof Error && error.message.includes("Speech request was cancelled"))
                )
                  return
                toast.error("Could not prepare voice preview", {
                  description: error instanceof Error ? error.message : String(error),
                })
              })
            }}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-accent"
            title="Preview voice"
          >
            <Play className="h-4 w-4" />
          </button>
          <button
            data-dev-voice-action="stop"
            type="button"
            onClick={() => {
              stopManagedSpeech()
              stopSpeaking.mutate()
            }}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-accent"
            title="Stop speaking"
          >
            <Square className="h-4 w-4" />
          </button>
        </div>
      </section>
    </div>
  )
}

function WhisperModelStatus({
  binaryReady,
  engineName = "whisper.cpp binary",
  model,
}: {
  binaryReady: boolean
  engineName?: string
  model?: { label: string; sizeBytes: number }
}) {
  const utils = trpc.useUtils()
  const {
    data: status,
    isLoading: statusLoading,
    isFetching: statusFetching,
    error: statusError,
    refetch: refetchStatus,
  } = trpc.speech.getSttModelStatus.useQuery(undefined, {
    refetchInterval: (query) => (query.state.data?.status === "downloading" ? 500 : false),
  })
  const download = trpc.speech.downloadSttModel.useMutation({
    onSettled: async () => {
      await utils.speech.getSttModelStatus.invalidate()
      await utils.speech.listAdapters.invalidate()
      await utils.voice.isAvailable.invalidate()
    },
  })

  const isDownloading = status?.status === "downloading" || download.isPending
  const modelLabel = model?.label ?? "Selected multilingual"
  const modelSize = model ? Math.round(model.sizeBytes / 1024 / 1024) : null
  const label = !binaryReady
    ? `${engineName} is not ready. Prepare the bundled engine, then download the model.`
    : status?.status === "present"
      ? `${modelLabel} installed (${Math.round(status.sizeBytes / 1024 / 1024)} MB).`
      : status?.status === "downloading"
        ? `Downloading ${modelLabel}… ${status.percent}%`
        : status?.status === "error"
          ? `Download failed: ${status.message}`
          : `${modelLabel} not downloaded yet${modelSize ? ` (about ${modelSize} MB)` : ""}.`

  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
      {statusLoading ? (
        <p className="text-xs text-muted-foreground" role="status">
          Loading speech model status…
        </p>
      ) : statusError ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-destructive" role="alert">
            Speech model status unavailable: {statusError.message}
          </p>
          <button
            type="button"
            className="text-xs font-medium underline underline-offset-2 disabled:opacity-50"
            disabled={statusFetching}
            onClick={() => void refetchStatus()}
          >
            {statusFetching ? "Retrying…" : "Retry"}
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{label}</p>
      )}
      {status?.status === "downloading" && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
          <div
            className="h-full bg-emerald-500 transition-all"
            style={{ width: `${status.percent}%` }}
          />
        </div>
      )}
      {binaryReady && !statusError && status?.status !== "present" && (
        <button
          type="button"
          disabled={isDownloading}
          onClick={() => download.mutate()}
          className="inline-flex h-8 items-center gap-2 rounded-md border border-border px-3 text-xs hover:bg-accent disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {isDownloading
            ? "Downloading…"
            : status?.status === "error"
              ? "Retry download"
              : "Download model"}
        </button>
      )}
    </div>
  )
}

function StatusLine({ available, text }: { available?: boolean; text: string }) {
  return (
    <p className={available ? "text-xs text-emerald-600" : "text-xs text-muted-foreground"}>
      {available ? "Available" : "Not ready"}: {text}
    </p>
  )
}
