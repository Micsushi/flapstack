import { AnimatePresence, motion } from "motion/react"
import { useCallback, useEffect, useLayoutEffect, useState, useRef } from "react"
import { createPortal } from "react-dom"
import { Button } from "./ui/button"
import { Input } from "./ui/input"

interface RenameDialogProps {
  isOpen: boolean
  onClose: () => void
  onSave: (name: string) => Promise<void>
  currentName: string
  isLoading?: boolean
  title?: string
  placeholder?: string
}

const EASING_CURVE = [0.55, 0.055, 0.675, 0.19] as const
const INTERACTION_DELAY_MS = 250

export function RenameDialog({
  isOpen,
  onClose,
  onSave,
  currentName,
  isLoading = false,
  title = "Rename",
  placeholder = "Name",
}: RenameDialogProps) {
  const [mounted, setMounted] = useState(false)
  const [name, setName] = useState(currentName)
  const [isSaving, setIsSaving] = useState(false)
  const saveRequest = useRef<symbol | null>(null)
  const openAtRef = useRef<number>(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setMounted(true)
  }, [])

  useLayoutEffect(() => {
    if (isOpen) {
      openAtRef.current = performance.now()
      setName(currentName)
      setIsSaving(false)
    }
    return () => {
      saveRequest.current = null
    }
  }, [isOpen, currentName])

  const handleAnimationComplete = () => {
    if (isOpen) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }

  const handleClose = useCallback(() => {
    const canInteract = performance.now() - openAtRef.current > INTERACTION_DELAY_MS
    if (!isOpen || !canInteract || saveRequest.current) return
    onClose()
  }, [isOpen, onClose])

  const handleSave = useCallback(async () => {
    if (!isOpen || saveRequest.current || isLoading) return
    const trimmedName = name.trim()
    if (!trimmedName || trimmedName === currentName) {
      handleClose()
      return
    }

    const request = Symbol()
    saveRequest.current = request
    let renamed = false
    try {
      setIsSaving(true)
      await onSave(trimmedName)
      renamed = true
    } catch {
    } finally {
      if (saveRequest.current === request) {
        saveRequest.current = null
        setIsSaving(false)
        if (renamed) handleClose()
      }
    }
  }, [currentName, handleClose, isLoading, isOpen, name, onSave])

  const requestSave = useCallback(() => {
    void handleSave().catch(() => console.warn("Could not finish saving the name"))
  }, [handleSave])

  useLayoutEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        handleClose()
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        requestSave()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [handleClose, isOpen, requestSave])

  if (!mounted) return null

  const portalTarget = typeof document !== "undefined" ? document.body : null
  if (!portalTarget) return null

  return createPortal(
    <AnimatePresence mode="wait" initial={false}>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              transition: { duration: 0.18, ease: EASING_CURVE },
            }}
            exit={{
              opacity: 0,
              pointerEvents: "none" as const,
              transition: { duration: 0.15, ease: EASING_CURVE },
            }}
            className="fixed inset-0 z-[45] bg-black/25"
            onClick={handleClose}
            style={{ pointerEvents: "auto" }}
            data-modal="rename-dialog"
          />

          <div className="fixed top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] z-[46] pointer-events-none">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.2, ease: EASING_CURVE }}
              onAnimationComplete={handleAnimationComplete}
              className="w-[90vw] max-w-[400px] pointer-events-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="bg-background rounded-2xl border shadow-2xl overflow-hidden"
                data-canvas-dialog
              >
                <div className="p-6">
                  <h2 className="text-xl font-semibold mb-4">{title}</h2>

                  <Input
                    ref={inputRef}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={placeholder}
                    className="w-full h-11 text-sm"
                    disabled={isSaving || isLoading}
                  />
                </div>

                <div className="bg-muted p-4 flex justify-between border-t border-border rounded-b-xl">
                  <Button
                    onClick={handleClose}
                    variant="ghost"
                    disabled={isSaving || isLoading}
                    className="rounded-md"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={requestSave}
                    variant="default"
                    disabled={!name.trim() || name.trim() === currentName || isSaving || isLoading}
                    className="rounded-md"
                  >
                    {isSaving || isLoading ? "Saving..." : "Save"}
                  </Button>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    portalTarget,
  )
}
