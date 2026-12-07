"use client"

import type { ReactNode } from "react"
import { Button } from "../../../components/ui/button"
import { CodexIcon } from "../../../components/ui/icons"
import { Input } from "../../../components/ui/input"
import { Logo } from "../../../components/ui/logo"
import type { CodexAuthMethod, CodexLoginFlowState } from "../hooks/use-codex-login-flow"

type CodexLoginContentProps = {
  state: CodexLoginFlowState
  method: CodexAuthMethod
  apiKey: string
  error: string | null
  canOpenBrowser: boolean
  browserControl?: ReactNode
  isOpeningUrl: boolean
  showConnectButton?: boolean
  isConnecting?: boolean
  onConnect?: () => void
  onOpenUrl: () => void
  onCancel?: () => void
  onRetry: () => void
  onMethodChange?: (method: CodexAuthMethod) => void
  onApiKeyChange: (value: string) => void
  onSubmitApiKey: () => void
}

export function CodexLoginContent({
  state,
  method,
  apiKey,
  error,
  canOpenBrowser,
  browserControl,
  isOpeningUrl,
  showConnectButton = false,
  isConnecting = false,
  onConnect,
  onOpenUrl,
  onCancel,
  onRetry,
  onMethodChange,
  onApiKeyChange,
  onSubmitApiKey,
}: CodexLoginContentProps) {
  const isApiKeyMode = method === "api_key"
  const showRetry = !isApiKeyMode && (state === "error" || state === "cancelled")
  const showConnect = !isApiKeyMode && showConnectButton && state === "idle"
  const showFooter = Boolean(error) || showRetry || showConnect || isApiKeyMode

  return (
    <div className="space-y-8">
      {onMethodChange && (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          {(["chatgpt", "api_key"] as const).map((nextMethod) => (
            <Button
              key={nextMethod}
              type="button"
              size="sm"
              variant={method === nextMethod ? "secondary" : "ghost"}
              onClick={() => onMethodChange(nextMethod)}
            >
              {nextMethod === "chatgpt" ? "ChatGPT" : "API key"}
            </Button>
          ))}
        </div>
      )}

      <div className="text-center space-y-4">
        <div className="flex items-center justify-center gap-2 p-2 mx-auto w-max rounded-full border border-border">
          <div className="w-10 h-10 rounded-full bg-primary flex items-center justify-center">
            <Logo className="w-5 h-5" fill="white" />
          </div>
          <div className="w-10 h-10 rounded-full bg-foreground flex items-center justify-center">
            <CodexIcon className="w-6 h-6 text-background" />
          </div>
        </div>
        <div className="space-y-1">
          <h1 className="text-base font-semibold tracking-tight">Connect OpenAI Codex</h1>
          <p className="text-sm text-muted-foreground">
            {isApiKeyMode ? "Connect with your API key" : "Connect your Codex subscription"}
          </p>

          {!isApiKeyMode && canOpenBrowser && (
            <p className="text-xs text-muted-foreground">
              <button
                type="button"
                onClick={onOpenUrl}
                disabled={isOpeningUrl}
                className="text-primary hover:underline disabled:opacity-50"
              >
                {isOpeningUrl ? "Opening…" : "Open sign-in again"}
              </button>
            </p>
          )}
        </div>
      </div>

      {browserControl}
      {!isApiKeyMode && state === "running" && onCancel && (
        <Button type="button" variant="outline" onClick={onCancel} className="w-full">
          Cancel sign-in
        </Button>
      )}

      {showFooter && (
        <div className={isApiKeyMode ? "space-y-4" : "space-y-6"}>
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}

          {isApiKeyMode ? (
            <>
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                placeholder="sk-..."
                className="font-mono"
                autoFocus
              />
              <Button
                onClick={onSubmitApiKey}
                disabled={isConnecting || apiKey.trim().length === 0}
                className="w-full"
              >
                {isConnecting ? "Connecting..." : "Connect with API key"}
              </Button>
            </>
          ) : (
            <>
              {showRetry && (
                <Button variant="secondary" onClick={onRetry} className="w-full">
                  Retry
                </Button>
              )}

              {showConnect && (
                <Button
                  onClick={onConnect}
                  disabled={!onConnect || isConnecting}
                  className="w-full"
                >
                  {isConnecting ? "Connecting..." : "Connect"}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
