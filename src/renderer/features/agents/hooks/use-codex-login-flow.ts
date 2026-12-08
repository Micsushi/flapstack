import type { ProviderSignInBrowser } from "../../../../shared/provider-sign-in-browser"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { normalizeCodexApiKey } from "../../../lib/atoms"
import { trpc, trpcClient } from "../../../lib/trpc"

export type CodexAuthMethod = "chatgpt" | "api_key"

export type CodexLoginFlowState = "idle" | "running" | "success" | "error" | "cancelled"

type NamedAccountIntent = { label: string } | { accountId: string }

type LoginAttempt = {
  named?: NamedAccountIntent
  sessionId: string | null
  sessionEnded: boolean
  verifying: boolean
  opening: boolean
  cancelling?: boolean
  cancelUnconfirmed?: boolean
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
  const [isCancelling, setIsCancelling] = useState(false)
  const [canOpenBrowser, setCanOpenBrowser] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [method, setMethod] = useState<CodexAuthMethod>("chatgpt")
  const [apiKeyInput, setApiKeyInput] = useState<string>("")
  const [browser, setBrowser] = useState<ProviderSignInBrowser>("system")

  const activeAttemptRef = useRef<LoginAttempt | null>(null)
  const sessionWorkRef = useRef<Promise<void> | null>(null)
  const lastErrorToastRef = useRef<string | null>(null)

  const startLoginMutation = trpc.codex.startLogin.useMutation()
  const setCredentialMutation = trpc.credentials.set.useMutation()
  const openLoginBrowser = trpc.codex.openLoginBrowser.useMutation()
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
    if (attempt?.sessionId && !attempt.sessionEnded && !attempt.cancelling) {
      const { sessionId } = attempt
      if (attempt.named) {
        const cancellation = cancelSession(sessionId)
        return queueSessionWork(() => cancellation)
      }
      return queueSessionWork(() => cancelSession(sessionId))
    }
  }, [cancelSession, queueSessionWork])

  const beginAttempt = useCallback(
    (named?: NamedAccountIntent) => {
      retireAttempt()?.catch(() => {})
      const attempt: LoginAttempt = {
        named,
        sessionId: null,
        sessionEnded: false,
        verifying: false,
        opening: false,
      }
      activeAttemptRef.current = attempt
      setSession(null)
      setIsCancelling(false)
      setCanOpenBrowser(false)
      lastErrorToastRef.current = null
      return attempt
    },
    [retireAttempt],
  )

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

  const openAttemptBrowser = useCallback(
    async (attempt: LoginAttempt) => {
      if (
        activeAttemptRef.current !== attempt ||
        !attempt.sessionId ||
        attempt.sessionEnded ||
        attempt.opening ||
        attempt.cancelling ||
        attempt.cancelUnconfirmed
      )
        return false

      attempt.opening = true
      setError(null)
      try {
        await openLoginBrowser.mutateAsync({ sessionId: attempt.sessionId })
        return (
          activeAttemptRef.current === attempt &&
          (!attempt.named ||
            (!attempt.sessionEnded && !attempt.cancelling && !attempt.cancelUnconfirmed))
        )
      } catch (openError) {
        if (
          activeAttemptRef.current === attempt &&
          !attempt.sessionEnded &&
          !attempt.cancelling &&
          !attempt.cancelUnconfirmed
        ) {
          setError(
            toErrorMessage(
              openError,
              "Could not open the selected browser. Try opening sign-in again.",
            ),
          )
        }
        return false
      } finally {
        attempt.opening = false
      }
    },
    [openLoginBrowser],
  )

  const openUrl = useCallback(async () => {
    const attempt = activeAttemptRef.current
    if (!attempt) return false
    const opening = openAttemptBrowser(attempt)
    if (attempt.named) {
      queueSessionWork(async () => {
        await opening
      }).catch(() => {})
    }
    return await opening
  }, [openAttemptBrowser, queueSessionWork])

  const retireUnavailableNamedAttempt = useCallback((attempt: LoginAttempt) => {
    attempt.sessionEnded = true
    activeAttemptRef.current = null
    setSession(null)
    setIsCancelling(false)
    setCanOpenBrowser(false)
    setState("cancelled")
    setError(null)
  }, [])

  const cancelNamedAttempt = useCallback(
    async (attempt: LoginAttempt, sessionId: string) => {
      attempt.cancelling = true
      setIsCancelling(true)
      setCanOpenBrowser(false)
      setError(null)
      const cancellation = trpcClient.codex.cancelLogin.mutate({ sessionId }).catch(() => null)
      queueSessionWork(async () => {
        await cancellation
      }).catch(() => {})
      const receipt = await cancellation
      attempt.cancelling = false
      if (activeAttemptRef.current !== attempt) return
      setIsCancelling(false)
      if (attempt.sessionEnded) return

      if (receipt?.found === false) {
        retireUnavailableNamedAttempt(attempt)
        return
      }
      const result = receipt?.found ? receipt.session : null
      if (!result || result.sessionId !== sessionId || !isTerminalState(result.state)) {
        attempt.cancelUnconfirmed = true
        setError("Could not confirm cancellation. You can try Cancel sign-in again.")
        return
      }

      attempt.sessionEnded = true
      setCanOpenBrowser(false)
      setState(result.state)
      setError(result.error || null)
      if (result.state === "success") {
        void trpcUtils.codex.listNamedAccounts.invalidate().catch(() => {})
      }
      return
    },
    [queueSessionWork, retireUnavailableNamedAttempt, trpcUtils],
  )

  const start = useCallback(
    async (named?: NamedAccountIntent) => {
      if (method === "api_key") {
        await saveApiKey()
        return
      }

      const attempt = beginAttempt(named)
      setError(null)
      setState("running")

      if (!named)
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
            return
          }
        } catch {}

      if (activeAttemptRef.current !== attempt) return

      try {
        await queueSessionWork(async () => {
          if (activeAttemptRef.current !== attempt) return
          let started
          if (named) {
            const reservation = await trpcClient.codex.reserveNamedLogin.mutate({ browser, named })
            if (activeAttemptRef.current !== attempt) {
              await cancelSession(reservation.sessionId)
              return
            }
            attempt.sessionId = reservation.sessionId
            started = await trpcClient.codex.beginNamedLogin.mutate({
              sessionId: reservation.sessionId,
            })
            if (!started) {
              if (activeAttemptRef.current !== attempt) return
              attempt.sessionEnded = true
              if (attempt.cancelling || attempt.cancelUnconfirmed) {
                setState("cancelled")
                setError(null)
              } else {
                const message = "Codex sign-in has ended. Start a new attempt."
                setState("error")
                setError(message)
                notifyError(message)
              }
              return
            }
            if (attempt.cancelling || attempt.cancelUnconfirmed || attempt.sessionEnded) return
          } else {
            started = await startLoginMutation.mutateAsync({ browser })
          }
          const sessionEnded = isTerminalState(started.state)
          if (activeAttemptRef.current !== attempt) {
            if (started.sessionId && !sessionEnded) await cancelSession(started.sessionId)
            return
          }

          attempt.sessionId = started.sessionId
          attempt.sessionEnded = sessionEnded
          setBrowser(started.browser)
          setSession(started.sessionId ? { id: started.sessionId, attempt } : null)
          setState(started.state === "success" && !named ? "running" : started.state)
          if (started.state === "success" && named) {
            void trpcUtils.codex.listNamedAccounts.invalidate().catch(() => {})
          }
          setCanOpenBrowser(started.canOpenBrowser)
          setError(started.error || null)
          if (
            started.state === "running" &&
            started.canOpenBrowser &&
            (await openAttemptBrowser(attempt))
          ) {
            toast.info("Waiting for Codex sign-in in your browser")
          }
          if (started.state === "error" && started.error) notifyError(started.error)
        })
      } catch (startError) {
        if (activeAttemptRef.current !== attempt) return
        if (attempt.named && attempt.sessionId) {
          if (!attempt.cancelling && !attempt.cancelUnconfirmed && !attempt.sessionEnded) {
            await cancelNamedAttempt(attempt, attempt.sessionId)
          }
          return
        }

        const message = toErrorMessage(startError, "Failed to start Codex login. Please try again.")
        setState("error")
        setError(message)
        notifyError(message)
      }
    },
    [
      beginAttempt,
      browser,
      cancelNamedAttempt,
      cancelSession,
      method,
      notifyError,
      openAttemptBrowser,
      queueSessionWork,
      saveApiKey,
      startLoginMutation,
      trpcUtils,
    ],
  )

  const cancel = useCallback(async () => {
    if (state === "success") {
      return
    }

    const attempt = activeAttemptRef.current
    if (attempt?.cancelling) return
    if (attempt?.named && attempt.sessionId && !attempt.sessionEnded) {
      return cancelNamedAttempt(attempt, attempt.sessionId)
    }

    const cancellation = retireAttempt()
    setSession(null)
    setCanOpenBrowser(false)
    setState("cancelled")
    setError(null)
    await cancellation
  }, [cancelNamedAttempt, retireAttempt, state])

  const reset = useCallback(() => {
    retireAttempt()?.catch(() => {})
    setSession(null)
    setIsCancelling(false)
    setState("idle")
    setCanOpenBrowser(false)
    setError(null)
    lastErrorToastRef.current = null
  }, [retireAttempt])

  useEffect(() => {
    if (!session || activeAttemptRef.current !== session.attempt || isTerminalState(state)) return
    const { attempt } = session
    if (attempt.named && sessionQuery.error?.data?.code === "NOT_FOUND") {
      retireUnavailableNamedAttempt(attempt)
      return
    }
    const data = sessionQuery.data
    if (!data || data.sessionId !== session.id) return
    attempt.sessionEnded = isTerminalState(data.state)

    setCanOpenBrowser(data.canOpenBrowser && !attempt.cancelling && !attempt.cancelUnconfirmed)
    if (data.state === "success") {
      if (attempt.named) {
        setState("success")
        setError(null)
        void trpcUtils.codex.listNamedAccounts.invalidate().catch(() => {})
        return
      }
      if (attempt.verifying) return
      attempt.verifying = true
      setState("running")
      setError(null)
      verifyConnectedSession(attempt).catch(() => {})
      return
    }

    setState(data.state)
    if (data.state !== "running") setError(data.error || null)
    if (data.state === "error") {
      const message = data.error || "Codex login failed. Please retry."
      if (message) {
        notifyError(message)
      }
    }
  }, [
    notifyError,
    retireUnavailableNamedAttempt,
    session,
    sessionQuery.data,
    sessionQuery.error,
    state,
    trpcUtils,
    verifyConnectedSession,
  ])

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
        setIsCancelling(false)
        setCanOpenBrowser(false)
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
    canOpenBrowser,
    error,
    isCancelling: isCancelling && state === "running",
    isRunning: state === "running",
    isOpeningUrl: openLoginBrowser.isPending,
    browser,
    setBrowser,
    start,
    saveApiKey,
    cancel,
    reset,
    openUrl,
    setMethod: setMethodAndResetError,
    setApiKeyInput,
  }
}
