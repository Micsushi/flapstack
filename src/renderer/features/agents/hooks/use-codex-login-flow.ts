import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { normalizeCodexApiKey } from "../../../lib/atoms"
import { trpc, trpcClient } from "../../../lib/trpc"

export type CodexAuthMethod = "chatgpt" | "api_key"

export type CodexLoginFlowState = "idle" | "running" | "success" | "error" | "cancelled"

type LoginAttempt = {
  sessionId: string | null
  sessionEnded: boolean
  verifying: boolean
}

const VERIFY_ATTEMPTS = 6
const VERIFY_DELAY_MS = 400

function isTerminalState(state: CodexLoginFlowState): boolean {
  return state === "success" || state === "error" || state === "cancelled"
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error
  }

  return fallback
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isConnectedForMethod(params: {
  integrationState?: string
  method: CodexAuthMethod
}): boolean {
  if (params.method === "chatgpt") {
    return params.integrationState === "connected_chatgpt"
  }

  return params.integrationState === "connected_api_key"
}

export function useCodexLoginFlow() {
  const [session, setSession] = useState<{ id: string; attempt: LoginAttempt } | null>(null)
  const sessionId = session?.id ?? null
  const [state, setState] = useState<CodexLoginFlowState>("idle")
  const [url, setUrl] = useState<string | null>(null)
  const [output, setOutput] = useState<string>("")
  const [error, setError] = useState<string | null>(null)
  const [method, setMethod] = useState<CodexAuthMethod>("chatgpt")
  const [apiKeyInput, setApiKeyInput] = useState<string>("")

  const activeAttemptRef = useRef<LoginAttempt | null>(null)
  const sessionWorkRef = useRef<Promise<void> | null>(null)
  const lastErrorToastRef = useRef<string | null>(null)

  const startLoginMutation = trpc.codex.startLogin.useMutation()
  const setCredentialMutation = trpc.credentials.set.useMutation()
  const openExternalMutation = trpc.external.openExternal.useMutation()
  const trpcUtils = trpc.useUtils()

  const sessionQuery = trpc.codex.getLoginSession.useQuery(
    { sessionId: sessionId || "" },
    {
      enabled: Boolean(sessionId) && !isTerminalState(state),
      refetchInterval: 1000,
      retry: false,
    },
  )

  const notifyError = useCallback((message: string) => {
    if (lastErrorToastRef.current === message) {
      return
    }

    lastErrorToastRef.current = message
    toast.error(message)
  }, [])

  // Invariant: A retired start's cancellation must settle before a replacement can reuse its server session.
  const queueSessionWork = useCallback((work: () => Promise<void>) => {
    const next = (sessionWorkRef.current ?? Promise.resolve()).then(work)
    sessionWorkRef.current = next.catch(() => {})
    return next
  }, [])

  const cancelSession = useCallback(async (sessionId: string) => {
    await trpcClient.codex.cancelLogin.mutate({ sessionId }).catch(() => {})
  }, [])

  const retireAttempt = useCallback(() => {
    const attempt = activeAttemptRef.current
    activeAttemptRef.current = null
    if (attempt?.sessionId && !attempt.sessionEnded) {
      const { sessionId } = attempt
      return queueSessionWork(() => cancelSession(sessionId))
    }
  }, [cancelSession, queueSessionWork])

  const beginAttempt = useCallback(() => {
    retireAttempt()?.catch(() => {})
    const attempt: LoginAttempt = { sessionId: null, sessionEnded: false, verifying: false }
    activeAttemptRef.current = attempt
    setSession(null)
    setUrl(null)
    lastErrorToastRef.current = null
    return attempt
  }, [retireAttempt])

  const verifyConnectedSession = useCallback(
    async (owner: LoginAttempt) => {
      let lastVerifyError: unknown = null

      for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
        if (activeAttemptRef.current !== owner) return
        try {
          const integration = await trpcClient.codex.getIntegration.query()
          if (activeAttemptRef.current !== owner) return
          if (
            isConnectedForMethod({
              integrationState: integration.state,
              method,
            })
          ) {
            await trpcUtils.codex.getIntegration.invalidate()
            if (activeAttemptRef.current !== owner) return
            setState("success")
            setError(null)
            toast.success("Codex connected successfully", { duration: 10000 })
            return
          }
        } catch (verifyError) {
          lastVerifyError = verifyError
        }

        if (activeAttemptRef.current !== owner) return
        if (attempt < VERIFY_ATTEMPTS - 1) {
          await sleep(VERIFY_DELAY_MS)
        }
      }

      const message = lastVerifyError
        ? toErrorMessage(lastVerifyError, "Failed to verify Codex login status. Please retry.")
        : "Codex login completed, but credentials were not detected. Please retry."

      setState("error")
      setError(message)
      notifyError(message)
    },
    [method, notifyError, trpcUtils],
  )

  const saveApiKey = useCallback(async () => {
    const attempt = beginAttempt()
    const normalized = normalizeCodexApiKey(apiKeyInput)
    if (!normalized) {
      const message = "Invalid API key format. Key should start with 'sk-'"
      setState("error")
      setError(message)
      notifyError(message)
      return false
    }

    const status = await setCredentialMutation.mutateAsync({
      id: "codex.api-key",
      secret: normalized,
    })
    if (activeAttemptRef.current === attempt) {
      setApiKeyInput("")
      setOutput("Using app-managed API key")
      setError(null)
      setState("success")
    }
    await trpcUtils.codex.getIntegration.invalidate()
    await trpcUtils.credentials.status.invalidate({ id: "codex.api-key" })
    if (activeAttemptRef.current !== attempt) return false
    if (status.persistence === "session") {
      toast.warning("Codex API key is available for this session only", {
        description: status.warning,
        duration: 10000,
      })
    } else {
      toast.success("Codex API key saved", { duration: 10000 })
    }
    return true
  }, [apiKeyInput, beginAttempt, notifyError, setCredentialMutation, trpcUtils])

  const start = useCallback(async () => {
    if (method === "api_key") {
      await saveApiKey()
      return
    }

    const attempt = beginAttempt()
    setError(null)
    setOutput("")

    try {
      const integration = await trpcClient.codex.getIntegration.query()
      if (activeAttemptRef.current !== attempt) return
      if (
        isConnectedForMethod({
          integrationState: integration.state,
          method,
        })
      ) {
        await trpcUtils.codex.getIntegration.invalidate()
        if (activeAttemptRef.current !== attempt) return
        setState("success")
        setOutput(integration.rawOutput || "Already connected")
        return
      }
    } catch {}

    if (activeAttemptRef.current !== attempt) return
    setState("running")

    try {
      await queueSessionWork(async () => {
        if (activeAttemptRef.current !== attempt) return
        const started = await startLoginMutation.mutateAsync()
        const sessionEnded = isTerminalState(started.state)
        if (activeAttemptRef.current !== attempt) {
          if (started.sessionId && !sessionEnded) await cancelSession(started.sessionId)
          return
        }

        attempt.sessionId = started.sessionId
        attempt.sessionEnded = sessionEnded
        setSession(started.sessionId ? { id: started.sessionId, attempt } : null)
        setState(started.state === "success" ? "running" : started.state)
        setUrl(started.url || null)
        setOutput(started.output || "")
        setError(started.error || null)
        toast.info("Waiting for Codex sign-in in your browser")
      })
    } catch (startError) {
      if (activeAttemptRef.current !== attempt) return

      const message = toErrorMessage(startError, "Failed to start Codex login. Please try again.")
      setState("error")
      setError(message)
      notifyError(message)
    }
  }, [
    beginAttempt,
    cancelSession,
    method,
    notifyError,
    queueSessionWork,
    saveApiKey,
    startLoginMutation,
    trpcUtils,
  ])

  const cancel = useCallback(async () => {
    if (state === "success") {
      return
    }

    const cancellation = retireAttempt()
    setSession(null)
    setUrl(null)
    setState("cancelled")
    await cancellation
  }, [retireAttempt, state])

  const reset = useCallback(() => {
    retireAttempt()?.catch(() => {})
    setSession(null)
    setState("idle")
    setUrl(null)
    setOutput("")
    setError(null)
    lastErrorToastRef.current = null
  }, [retireAttempt])

  const openUrl = useCallback(async () => {
    const attempt = activeAttemptRef.current
    if (!url) {
      setError("Auth URL is not available yet")
      return false
    }
    if (!attempt || session?.attempt !== attempt || attempt.sessionEnded) return false

    try {
      await openExternalMutation.mutateAsync(url)
      return activeAttemptRef.current === attempt
    } catch (openError) {
      if (activeAttemptRef.current === attempt) {
        setError(toErrorMessage(openError, "Failed to open auth URL"))
      }
      return false
    }
  }, [openExternalMutation, session, url])

  useEffect(() => {
    const data = sessionQuery.data
    if (
      !data ||
      !session ||
      data.sessionId !== session.id ||
      activeAttemptRef.current !== session.attempt ||
      isTerminalState(state)
    )
      return
    const { attempt } = session
    attempt.sessionEnded = isTerminalState(data.state)

    if (data.url) {
      setUrl(data.url)
    }
    setOutput(data.output || "")
    if (data.state === "success") {
      if (attempt.verifying) return
      attempt.verifying = true
      setState("running")
      setError(null)
      verifyConnectedSession(attempt).catch(() => {})
      return
    }

    setState(data.state)
    setError(data.error || null)
    if (data.state === "error") {
      const message = data.error || "Codex login failed. Please retry."
      if (message) {
        notifyError(message)
      }
    }
  }, [notifyError, session, sessionQuery.data, state, verifyConnectedSession])

  useLayoutEffect(() => {
    return () => {
      retireAttempt()?.catch(() => {})
    }
  }, [retireAttempt])

  const setMethodAndResetError = useCallback(
    (nextMethod: CodexAuthMethod) => {
      if (nextMethod !== method) {
        retireAttempt()?.catch(() => {})
        setSession(null)
        setUrl(null)
        setState("idle")
      } else if (state !== "running") {
        setState("idle")
      }
      setMethod(nextMethod)
      setError(null)
    },
    [method, retireAttempt, state],
  )

  return {
    sessionId,
    state,
    method,
    apiKeyInput,
    url,
    output,
    error,
    isRunning: state === "running",
    isOpeningUrl: openExternalMutation.isPending,
    start,
    saveApiKey,
    cancel,
    reset,
    openUrl,
    setMethod: setMethodAndResetError,
    setApiKeyInput,
  }
}
