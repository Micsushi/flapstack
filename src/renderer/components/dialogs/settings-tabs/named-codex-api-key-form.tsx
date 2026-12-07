import { useEffect, useRef, useState, type FormEvent } from "react"
import { trpc, trpcClient } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"

type Attempt = { id: string; cancelling: boolean }
const safeError = "Could not save the named Codex API key. Check the key and try again."

export function NamedCodexApiKeyForm() {
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState(false)
  const [saved, setSaved] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const owner = useRef<Attempt | null>(null)
  const utils = trpc.useUtils()

  useEffect(
    () => () => {
      const current = owner.current
      owner.current = null
      if (current)
        trpcClient.codex.cancelNamedApiKey.mutate({ attemptId: current.id }).catch(() => {})
    },
    [],
  )

  const hide = () => {
    setVisible(false)
    trigger.current?.focus()
  }

  const cancel = () => {
    const current = owner.current
    if (!current) {
      setError(false)
      hide()
      return
    }
    if (current.cancelling) return
    current.cancelling = true
    setCancelling(true)
    trpcClient.codex.cancelNamedApiKey.mutate({ attemptId: current.id }).catch(() => {
      if (owner.current !== current) return
      current.cancelling = false
      setCancelling(false)
      setError(true)
    })
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (owner.current) return
    const form = event.currentTarget
    const keyInput = form.elements.namedItem("named-codex-key")
    const labelInput = form.elements.namedItem("named-codex-label")
    if (!(keyInput instanceof HTMLInputElement) || !(labelInput instanceof HTMLInputElement)) return
    const key = keyInput.value.trim()
    const label = labelInput.value.trim()
    keyInput.value = ""
    if (!key || !label) {
      setError(true)
      return
    }

    const current = { id: crypto.randomUUID(), cancelling: false }
    owner.current = current
    setError(false)
    setPending(true)
    try {
      const result = await trpcClient.codex.addNamedApiKey.mutate({
        attemptId: current.id,
        label,
        key,
      })
      if (owner.current !== current) return
      if (result.status === "saved") {
        setSaved(true)
        utils.codex.listNamedAccounts.invalidate().catch(() => {})
      }
      hide()
    } catch {
      if (owner.current === current) setError(true)
    } finally {
      if (owner.current === current) {
        owner.current = null
        setPending(false)
        setCancelling(false)
      }
    }
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        ref={trigger}
        aria-expanded={visible}
        onClick={() => {
          if (visible) {
            cancel()
            return
          }
          setSaved(false)
          setError(false)
          setVisible(true)
        }}
      >
        Add Codex API key account
      </Button>
      {saved && (
        <p role="status" className="text-xs text-muted-foreground">
          API key saved. Select the account for new chats.
        </p>
      )}
      {visible && (
        <form
          aria-label="Named Codex API key account"
          aria-busy={pending}
          className="space-y-2 rounded-md border p-2"
          onSubmit={(event) => {
            submit(event).catch(() => setError(true))
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }}
        >
          <label className="block text-sm font-medium">
            Account name
            <Input name="named-codex-label" autoFocus required maxLength={80} disabled={pending} />
          </label>
          <label className="block text-sm font-medium">
            OpenAI API key
            <Input
              name="named-codex-key"
              type="password"
              required
              maxLength={2048}
              autoComplete="new-password"
              spellCheck={false}
              disabled={pending}
            />
          </label>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {safeError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Saving…" : "Save API key"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cancelling}
              onClick={cancel}
            >
              {cancelling ? "Cancelling…" : "Cancel"}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
