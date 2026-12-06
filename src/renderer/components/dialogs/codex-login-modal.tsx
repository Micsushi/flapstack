"use client"

import { useAtom, useSetAtom } from "jotai"
import { X } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { pendingAuthRetryMessageAtom } from "../../features/agents/atoms"
import { CodexLoginContent } from "../../features/agents/components/codex-login-content"
import { useCodexLoginFlow } from "../../features/agents/hooks/use-codex-login-flow"
import {
  agentsSettingsDialogActiveTabAtom,
  agentsSettingsDialogOpenAtom,
  codexLoginModalMethodAtom,
  codexLoginModalOpenAtom,
  codexOnboardingAuthMethodAtom,
  codexOnboardingCompletedAtom,
  type SettingsTab,
} from "../../lib/atoms"
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from "../ui/alert-dialog"

type CodexLoginModalProps = {
  autoStart?: boolean
}

export function CodexLoginModal({ autoStart = true }: CodexLoginModalProps) {
  const [open, setOpen] = useAtom(codexLoginModalOpenAtom)
  const [requestedMethod, setRequestedMethod] = useAtom(codexLoginModalMethodAtom)
  const setSettingsOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setSettingsActiveTab = useSetAtom(agentsSettingsDialogActiveTabAtom)
  const setCodexOnboardingCompleted = useSetAtom(codexOnboardingCompletedAtom)
  const setCodexOnboardingAuthMethod = useSetAtom(codexOnboardingAuthMethodAtom)
  const [pendingAuthRetry, setPendingAuthRetry] = useAtom(pendingAuthRetryMessageAtom)
  const didInitForOpenRef = useRef(false)
  const didStartForOpenRef = useRef(false)
  const dialogScopeRef = useRef<{ attempt: object | null; autoOpen: boolean } | null>(null)
  const [readyToOpenAttempt, setReadyToOpenAttempt] = useState<object | null>(null)
  const [initializedScope, setInitializedScope] = useState<object | null>(null)
  const isAuthRetryFlow = pendingAuthRetry?.provider === "codex"
  const shouldAutoStartForCurrentFlow = autoStart && !isAuthRetryFlow

  const {
    state,
    method,
    apiKeyInput,
    url,
    error,
    isRunning,
    isOpeningUrl,
    start,
    saveApiKey,
    setMethod,
    setApiKeyInput,
    cancel,
    reset,
    openUrl,
  } = useCodexLoginFlow()

  useLayoutEffect(() => {
    if (!open) return
    dialogScopeRef.current = { attempt: null, autoOpen: false }
    return () => {
      dialogScopeRef.current = null
      didInitForOpenRef.current = false
      didStartForOpenRef.current = false
    }
  }, [open])

  const startSignIn = useCallback(
    (autoOpen = false) => {
      const scope = dialogScopeRef.current
      if (!scope) return
      const attempt = {}
      scope.attempt = attempt
      scope.autoOpen = autoOpen
      start()
        .then(() => {
          if (dialogScopeRef.current === scope && scope.attempt === attempt && scope.autoOpen) {
            setReadyToOpenAttempt(attempt)
          }
        })
        .catch(() => {
          if (dialogScopeRef.current === scope && scope.attempt === attempt) {
            scope.autoOpen = false
            toast.error("Could not start Codex sign-in")
          }
        })
    },
    [start],
  )

  const handleSaveApiKey = () => {
    const scope = dialogScopeRef.current
    if (!scope) return
    const attempt = {}
    scope.attempt = attempt
    scope.autoOpen = false
    saveApiKey().catch(() => {
      if (dialogScopeRef.current === scope && scope.attempt === attempt) {
        toast.error("Could not save the Codex API key")
      }
    })
  }

  const handleOpenUrl = useCallback(() => {
    const scope = dialogScopeRef.current
    if (!scope) return
    const attempt = scope.attempt
    openUrl().catch(() => {
      if (dialogScopeRef.current === scope && scope.attempt === attempt) {
        toast.error("Could not open Codex sign-in")
      }
    })
  }, [openUrl])

  const clearPendingRetryIfNeeded = () => {
    if (
      pendingAuthRetry &&
      pendingAuthRetry.provider === "codex" &&
      !pendingAuthRetry.readyToRetry
    ) {
      setPendingAuthRetry(null)
    }
  }

  useEffect(() => {
    const scope = dialogScopeRef.current
    if (!open || !scope) return

    if (!didInitForOpenRef.current) {
      didInitForOpenRef.current = true
      reset()
      setInitializedScope(scope)
      if (requestedMethod && requestedMethod !== method) {
        setMethod(requestedMethod)
        return
      }
    }

    if (!shouldAutoStartForCurrentFlow || method !== "chatgpt") {
      return
    }

    if (didStartForOpenRef.current) {
      return
    }

    didStartForOpenRef.current = true
    startSignIn()
  }, [method, open, requestedMethod, reset, setMethod, shouldAutoStartForCurrentFlow, startSignIn])

  useEffect(() => {
    const scope = dialogScopeRef.current
    if (!scope?.autoOpen || method !== "chatgpt" || scope.attempt !== readyToOpenAttempt) {
      return
    }

    if (state === "error" || state === "cancelled" || state === "success") {
      scope.autoOpen = false
      return
    }

    if (url) {
      scope.autoOpen = false
      handleOpenUrl()
    }
  }, [handleOpenUrl, method, readyToOpenAttempt, state, url])

  useEffect(() => {
    if (
      !open ||
      state !== "success" ||
      !initializedScope ||
      dialogScopeRef.current !== initializedScope
    ) {
      return
    }

    setCodexOnboardingCompleted(true)
    setCodexOnboardingAuthMethod(method)

    if (pendingAuthRetry?.provider === "codex" && !pendingAuthRetry.readyToRetry) {
      setPendingAuthRetry({ ...pendingAuthRetry, readyToRetry: true })
    }

    dialogScopeRef.current = null
    setRequestedMethod(null)
    setOpen(false)
  }, [
    initializedScope,
    method,
    open,
    pendingAuthRetry,
    setCodexOnboardingAuthMethod,
    setCodexOnboardingCompleted,
    setOpen,
    setPendingAuthRetry,
    setRequestedMethod,
    state,
  ])

  const handleConnect = () => {
    if (method === "api_key") {
      handleSaveApiKey()
      return
    }

    startSignIn(true)
  }

  const handleMethodChange = (nextMethod: typeof method) => {
    const scope = dialogScopeRef.current
    if (!scope || nextMethod === method) return
    const attempt = {}
    scope.attempt = attempt
    scope.autoOpen = false
    cancel()
      .then(() => {
        if (dialogScopeRef.current !== scope || scope.attempt !== attempt) return
        didStartForOpenRef.current = false
        reset()
        setMethod(nextMethod)
      })
      .catch(() => {
        if (dialogScopeRef.current === scope && scope.attempt === attempt) {
          toast.error("Could not change the Codex sign-in method")
        }
      })
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      dialogScopeRef.current = null
      cancel().catch(() => console.warn("Could not cancel Codex sign-in"))
      clearPendingRetryIfNeeded()
      setRequestedMethod(null)
    }
    setOpen(nextOpen)
  }

  const handleOpenModelsSettings = () => {
    dialogScopeRef.current = null
    clearPendingRetryIfNeeded()
    setSettingsActiveTab("models" as SettingsTab)
    setSettingsOpen(true)
    setOpen(false)
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="w-[380px] p-6">
        <AlertDialogCancel className="absolute right-4 top-4 h-6 w-6 p-0 border-0 bg-transparent hover:bg-muted rounded-sm opacity-70 hover:opacity-100">
          <X className="h-4 w-4" />
          <span className="sr-only">Close</span>
        </AlertDialogCancel>

        <CodexLoginContent
          state={state}
          method={method}
          apiKey={apiKeyInput}
          error={error}
          url={url}
          isOpeningUrl={isOpeningUrl}
          showConnectButton={!shouldAutoStartForCurrentFlow}
          isConnecting={isRunning || isOpeningUrl}
          onConnect={handleConnect}
          onOpenUrl={handleOpenUrl}
          onRetry={() => {
            if (method === "api_key") {
              handleSaveApiKey()
              return
            }

            if (shouldAutoStartForCurrentFlow) {
              startSignIn()
              return
            }

            handleConnect()
          }}
          onMethodChange={handleMethodChange}
          onApiKeyChange={setApiKeyInput}
          onSubmitApiKey={handleSaveApiKey}
        />

        {isAuthRetryFlow && (
          <div className="text-center !mt-2">
            <button
              type="button"
              onClick={handleOpenModelsSettings}
              className="text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
            >
              Connect with API key in Settings
            </button>
          </div>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}
