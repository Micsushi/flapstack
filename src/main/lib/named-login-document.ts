import { randomUUID } from "node:crypto"
import { ipcMain, type BrowserWindow, type IpcMainEvent, type WebContents } from "electron"
import {
  NAMED_LOGIN_DOCUMENT_CHALLENGE,
  NAMED_LOGIN_DOCUMENT_READY,
} from "../../shared/named-login-document-ipc"

export interface NamedLoginDocument {
  readonly id: symbol
  isCurrent(): boolean
  onLost(listener: () => void): () => void
}

type Frame = Readonly<{ key: string; url: string; process: number; routing: number }>
type Transition = {
  url: string
  prior?: Frame
  witness?: Frame
  challenge?: string
}
type LoginIpcSource = Pick<IpcMainEvent, "sender" | "senderFrame">

type Tracker = {
  capture(event: LoginIpcSource): NamedLoginDocument | undefined
  ready(event: LoginIpcSource, nonce: unknown): void
}

const trackers = new WeakMap<WebContents, Tracker>()
let receiverAttached = false

export function captureNamedLoginDocument(event: LoginIpcSource) {
  return trackers.get(event.sender)?.capture(event)
}

export function trackNamedLoginDocument(window: BrowserWindow, rendererUrl: string) {
  const contents = window.webContents
  const renderer = new URL(rendererUrl)
  let document: { lease: NamedLoginDocument; frame: Frame; listeners: Set<() => void> } | undefined
  let transition: Transition | undefined
  let ambiguous = false

  const trusted = (url: string) => {
    try {
      const actual = new URL(url)
      return (
        actual.protocol === renderer.protocol &&
        actual.host === renderer.host &&
        actual.pathname === renderer.pathname &&
        !actual.username &&
        !actual.password
      )
    } catch {
      return false
    }
  }
  const alive = () => !window.isDestroyed() && !contents.isDestroyed() && !contents.isCrashed()
  const ready = () => alive() && !contents.isLoadingMainFrame()

  function frame(event?: LoginIpcSource): Frame | undefined {
    if (!alive()) return
    try {
      const actual = event ? event.senderFrame : contents.mainFrame
      if (!actual || actual.detached || actual !== contents.mainFrame) return
      return Object.freeze({
        key: [contents.id, actual.processId, actual.routingId, actual.frameTreeNodeId].join("/"),
        url: actual.url,
        process: actual.processId,
        routing: actual.routingId,
      })
    } catch {
      return
    }
  }

  function revoke() {
    const previous = document
    document = undefined
    if (!previous) return
    const callbacks = [...previous.listeners]
    previous.listeners.clear()
    for (const listener of callbacks) listener()
  }

  function refuse() {
    transition = undefined
    ambiguous = true
    revoke()
  }

  function challenge() {
    const candidate = transition
    if (!candidate?.witness || candidate.challenge || !ready()) return
    if (frame()?.key !== candidate.witness.key) {
      refuse()
      return
    }
    candidate.challenge = randomUUID()
    try {
      contents.mainFrame.send(NAMED_LOGIN_DOCUMENT_CHALLENGE, candidate.challenge)
    } catch {
      candidate.challenge = undefined
    }
  }

  function stop() {
    transition = undefined
    revoke()
    trackers.delete(contents)
  }

  if (!receiverAttached) {
    receiverAttached = true
    ipcMain.on(NAMED_LOGIN_DOCUMENT_READY, (event, nonce: unknown) => {
      trackers.get(event.sender)?.ready(event, nonce)
    })
  }
  trackers.set(contents, {
    capture(event) {
      const existing = document
      if (existing?.lease.isCurrent() && frame(event)?.key === existing.frame.key)
        return existing.lease
    },
    ready(event, nonce) {
      const candidate = transition
      if (!candidate?.witness || !candidate.challenge || nonce !== candidate.challenge || !ready())
        return
      const actual = frame(event)
      if (!actual || actual.key !== candidate.witness.key) return
      transition = undefined
      const listeners = new Set<() => void>()
      const lease: NamedLoginDocument = Object.freeze({
        id: Symbol("named Codex Browser document"),
        isCurrent: () => document?.lease === lease && ready() && frame()?.key === actual.key,
        onLost(listener: () => void) {
          if (lease.isCurrent()) listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      })
      document = { lease, frame: actual, listeners }
    },
  })
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument, url }) => {
    if (!isMainFrame || isSameDocument || ambiguous) return
    if (transition) {
      refuse()
      return
    }
    const prior = document?.frame
    revoke()
    transition = { url, prior }
  })
  contents.on("did-frame-navigate", (_event, url, code, _status, top, process, routing) => {
    if (!top || ambiguous) return
    const actual = frame()
    if (
      !transition ||
      transition.witness ||
      transition.url !== url ||
      !actual ||
      !trusted(url) ||
      actual.url !== url ||
      actual.process !== process ||
      actual.routing !== routing ||
      (code !== -1 && (code < 200 || code >= 300))
    ) {
      refuse()
      return
    }
    transition.witness = actual
  })
  contents.on("did-stop-loading", challenge)
  contents.on("did-finish-load", challenge)
  contents.on("did-fail-provisional-load", (_event, _code, _description, _url, top) => {
    if (top) refuse()
  })
  contents.on("render-process-gone", () => {
    transition = undefined
    revoke()
  })
  window.once("closed", stop)
  contents.once("destroyed", stop)

  return {
    preventedTopNavigation(url: string) {
      const candidate = transition
      if (
        !candidate?.prior ||
        candidate.url !== url ||
        candidate.witness ||
        frame()?.key !== candidate.prior.key
      )
        return
      candidate.witness = candidate.prior
    },
  }
}
