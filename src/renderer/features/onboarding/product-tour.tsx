import { useAtom } from "jotai"
import { ChevronLeft, ChevronRight, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  readProductTourState,
  shouldAutoStartProductTour,
  writeProductTourState,
} from "../../../shared/product-tour"
import { agentsSidebarOpenAtom, desktopViewAtom } from "../agents/atoms"

const PRODUCT_TOUR_START_EVENT = "flapstack:start-product-tour"

const PRODUCT_TOUR_STEPS = [
  {
    selector: '[data-tour="workspace"]',
    title: "Your workspace",
    body: "This is your main work area. Start by choosing a project, then open or create a chat.",
  },
  {
    selector: '[data-tour="sidebar"]',
    title: "Projects and chats",
    body: "Projects, tasks, drafts, and chats stay organized here. Resize this panel when you need more room.",
  },
  {
    selector: '[data-tour="scope"]',
    title: "Choose the scope",
    body: "A chat can be global, attached to a project, or focused on one task.",
  },
  {
    selector: '[data-tour="model"]',
    title: "Choose a model",
    body: "Pick the provider and model for this chat. Existing chats keep their saved model.",
  },
  {
    selector: '[data-tour="prompt"]',
    title: "Describe the work",
    body: "Write what you want changed or investigated. You can also attach files and images.",
  },
  {
    selector: '[data-tour="runtime"]',
    title: "Choose a runtime",
    body: "Automatic shows the runtime selected for this chat. Choose a specific runtime before sending the first message.",
  },
  {
    selector: '[data-tour="mode"]',
    title: "Set the chat mode",
    body: "Choose Write, Plan or Review for the task. Check the chat permissions separately before starting work.",
  },
  {
    selector: '[data-tour="settings"]',
    title: "Settings",
    body: "Configure runtimes, providers, permissions, notifications, and rerun this tutorial.",
  },
] as const

export function startProductTour(): void {
  window.dispatchEvent(new Event(PRODUCT_TOUR_START_EVENT))
}

function findAvailableStep(start: number, direction: 1 | -1): number {
  for (let index = start; index >= 0 && index < PRODUCT_TOUR_STEPS.length; index += direction) {
    const target = document.querySelector<HTMLElement>(PRODUCT_TOUR_STEPS[index].selector)
    if (isAvailableTarget(target)) return index
  }
  return -1
}

function isAvailableTarget(target: HTMLElement | null): target is HTMLElement {
  const rect = target?.getBoundingClientRect()
  return Boolean(target?.isConnected && rect && rect.width > 0 && rect.height > 0)
}

function restoreTourFocus(preferred: HTMLElement | null): void {
  window.setTimeout(() => {
    const settings = document.querySelector<HTMLElement>('[data-tour="settings"]')
    const firstStep = findAvailableStep(0, 1)
    const firstTarget =
      firstStep >= 0
        ? document.querySelector<HTMLElement>(PRODUCT_TOUR_STEPS[firstStep].selector)
        : null
    const target = preferred?.isConnected
      ? preferred
      : isAvailableTarget(settings)
        ? settings
        : firstTarget?.isConnected
          ? firstTarget
          : document.body
    if (!target.hasAttribute("tabindex") && !target.matches("button, a, input, select, textarea")) {
      target.tabIndex = -1
    }
    target.focus({ preventScroll: true })
  }, 0)
}

export function ProductTour() {
  const [, setDesktopView] = useAtom(desktopViewAtom)
  const [, setSidebarOpen] = useAtom(agentsSidebarOpenAtom)
  const [isOpen, setIsOpen] = useState(false)
  const [stepIndex, setStepIndex] = useState(0)
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null)
  const nextButtonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const focusedStepRef = useRef<number | null>(null)

  const openTour = useCallback(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDesktopView(null)
    setSidebarOpen(true)
    window.setTimeout(() => {
      const firstStep = findAvailableStep(0, 1)
      if (firstStep < 0) {
        restoreTourFocus(restoreFocusRef.current)
        restoreFocusRef.current = null
        return
      }
      setStepIndex(firstStep)
      setIsOpen(true)
    }, 0)
  }, [setDesktopView, setSidebarOpen])

  const closeTour = useCallback((status: "completed" | "dismissed") => {
    try {
      writeProductTourState(localStorage, status)
    } catch {}
    setIsOpen(false)
    setTargetRect(null)
    restoreTourFocus(restoreFocusRef.current)
    restoreFocusRef.current = null
  }, [])

  const goNext = useCallback(() => {
    const nextStep = findAvailableStep(stepIndex + 1, 1)
    if (nextStep < 0) {
      closeTour("completed")
      return
    }
    setStepIndex(nextStep)
  }, [closeTour, stepIndex])

  const goBack = useCallback(() => {
    const previousStep = findAvailableStep(stepIndex - 1, -1)
    if (previousStep >= 0) setStepIndex(previousStep)
  }, [stepIndex])

  useEffect(() => {
    let checkAutoStart = true
    const handleManualStart = () => {
      checkAutoStart = false
      openTour()
    }
    window.addEventListener(PRODUCT_TOUR_START_EVENT, handleManualStart)

    window.desktopApi
      ?.isPackaged()
      .then((isPackaged) => {
        if (
          checkAutoStart &&
          shouldAutoStartProductTour({
            isPackaged,
            state: readProductTourState(localStorage),
          })
        ) {
          openTour()
        }
      })
      .catch(() => undefined)

    return () => {
      checkAutoStart = false
      window.removeEventListener(PRODUCT_TOUR_START_EVENT, handleManualStart)
    }
  }, [openTour])

  useEffect(() => {
    if (!isOpen) return
    const step = PRODUCT_TOUR_STEPS[stepIndex]
    const target = document.querySelector<HTMLElement>(step.selector)
    if (!target) {
      goNext()
      return
    }

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
    target.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    })
    const updateRect = () => {
      const rect = target.getBoundingClientRect()
      if (!target.isConnected || rect.width <= 0 || rect.height <= 0) {
        goNext()
        return
      }
      setTargetRect(rect)
    }
    const frame = requestAnimationFrame(() => {
      updateRect()
    })
    window.addEventListener("resize", updateRect)
    window.addEventListener("scroll", updateRect, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("resize", updateRect)
      window.removeEventListener("scroll", updateRect, true)
    }
  }, [goNext, isOpen, stepIndex])

  useEffect(() => {
    if (!isOpen) {
      focusedStepRef.current = null
      return
    }
    if (!targetRect || focusedStepRef.current === stepIndex) return
    focusedStepRef.current = stepIndex
    nextButtonRef.current?.focus()
  }, [isOpen, stepIndex, targetRect])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        closeTour("dismissed")
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        goNext()
      } else if (event.key === "ArrowLeft") {
        event.preventDefault()
        goBack()
      } else if (event.key === "Tab") {
        const buttons = Array.from(
          dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
        )
        if (buttons.length === 0) return
        const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
        event.preventDefault()
        const nextIndex = event.shiftKey
          ? currentIndex <= 0
            ? buttons.length - 1
            : currentIndex - 1
          : currentIndex < 0 || currentIndex === buttons.length - 1
            ? 0
            : currentIndex + 1
        buttons[nextIndex].focus()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [closeTour, goBack, goNext, isOpen])

  if (!isOpen || !targetRect || typeof document === "undefined") return null

  const step = PRODUCT_TOUR_STEPS[stepIndex]
  const panelWidth = Math.min(320, window.innerWidth - 24)
  const panelLeft = Math.max(12, Math.min(targetRect.left, window.innerWidth - panelWidth - 12))
  const fitsBelow = targetRect.bottom + 180 < window.innerHeight
  const panelTop = fitsBelow ? targetRect.bottom + 12 : Math.max(12, targetRect.top - 168)
  const hasPrevious = findAvailableStep(stepIndex - 1, -1) >= 0
  const hasNext = findAvailableStep(stepIndex + 1, 1) >= 0

  return createPortal(
    <>
      <div className="fixed inset-0 z-[70]" aria-hidden="true" />
      <div
        className="pointer-events-none fixed z-[71] rounded-lg border-2 border-primary shadow-[0_0_0_9999px_rgba(0,0,0,0.58)] transition-[left,top,width,height] duration-150 motion-reduce:transition-none"
        style={{
          left: targetRect.left - 5,
          top: targetRect.top - 5,
          width: targetRect.width + 10,
          height: targetRect.height + 10,
        }}
        aria-hidden="true"
      />
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-tour-title"
        aria-describedby="product-tour-description"
        className="fixed z-[72] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-2xl"
        style={{ left: panelLeft, top: panelTop, width: panelWidth }}
      >
        <button
          type="button"
          onClick={() => closeTour("dismissed")}
          className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Close tutorial"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="pr-7">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {stepIndex + 1} of {PRODUCT_TOUR_STEPS.length}
          </div>
          <h2 id="product-tour-title" className="mt-1 text-sm font-semibold">
            {step.title}
          </h2>
          <p
            id="product-tour-description"
            className="mt-1 text-xs leading-relaxed text-muted-foreground"
          >
            {step.body}
          </p>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <button
            type="button"
            onClick={goBack}
            disabled={!hasPrevious}
            className="flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:invisible"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Back
          </button>
          <button
            ref={nextButtonRef}
            type="button"
            onClick={goNext}
            className="flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            {hasNext ? "Next" : "Done"}
            {hasNext && <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        </div>
      </section>
    </>,
    document.body,
  )
}
