let _linkPopup: HTMLDivElement | undefined
let _isMouseOverPopup = false
let _removeTimeout: ReturnType<typeof setTimeout> | undefined
let _showTimeout: ReturnType<typeof setTimeout> | undefined
let _pendingUrl: string | undefined
let _currentUrl: string | undefined

const SHOW_DELAY = 400

export function isMac(): boolean {
  return typeof navigator !== "undefined" ? /Mac/.test(navigator.platform) : false
}

export function getModifierKeyName(): string {
  return isMac() ? "Cmd" : "Ctrl"
}

export function isModifierPressed(event: MouseEvent): boolean {
  return isMac() ? event.metaKey : event.ctrlKey
}

function forceRemoveLinkPopup(): void {
  if (_showTimeout) {
    clearTimeout(_showTimeout)
    _showTimeout = undefined
  }
  if (_removeTimeout) {
    clearTimeout(_removeTimeout)
    _removeTimeout = undefined
  }
  if (_linkPopup) {
    _linkPopup.remove()
    _linkPopup = undefined
  }
  _isMouseOverPopup = false
  _pendingUrl = undefined
  _currentUrl = undefined
}

export function removeLinkPopup(): void {
  if (_showTimeout) {
    clearTimeout(_showTimeout)
    _showTimeout = undefined
  }
  _pendingUrl = undefined

  if (_removeTimeout) {
    clearTimeout(_removeTimeout)
  }

  _removeTimeout = setTimeout(() => {
    if (!_isMouseOverPopup && _linkPopup) {
      _linkPopup.remove()
      _linkPopup = undefined
      _currentUrl = undefined
    }
    _removeTimeout = undefined
  }, 150)
}

/**
 * Show a popup with the link URL and instructions.
 * @param event - The mouse event
 * @param text - The URL text to display
 * @param onOpen - Optional callback to open the link when "Follow link" is clicked
 */
export function showLinkPopup(
  event: MouseEvent,
  text: string,
  onOpen?: (url: string) => void,
): void {
  if (_currentUrl === text || _pendingUrl === text) {
    return
  }

  if (_linkPopup || _showTimeout) {
    forceRemoveLinkPopup()
  }

  if (_removeTimeout) {
    clearTimeout(_removeTimeout)
    _removeTimeout = undefined
  }

  const clientX = event.clientX
  const clientY = event.clientY

  _pendingUrl = text

  _showTimeout = setTimeout(() => {
    _showTimeout = undefined
    _pendingUrl = undefined
    _currentUrl = text
    createAndShowPopup(clientX, clientY, text, onOpen)
  }, SHOW_DELAY)
}

function createAndShowPopup(
  clientX: number,
  clientY: number,
  text: string,
  onOpen?: (url: string) => void,
): void {
  const popup = document.createElement("div")
  popup.classList.add("xterm-link-popup")

  popup.addEventListener("mouseenter", () => {
    _isMouseOverPopup = true
    if (_removeTimeout) {
      clearTimeout(_removeTimeout)
      _removeTimeout = undefined
    }
  })
  popup.addEventListener("mouseleave", () => {
    _isMouseOverPopup = false
    forceRemoveLinkPopup()
  })

  const followLink = document.createElement("span")
  followLink.innerText = "Follow link"
  followLink.style.color = "#2563eb"
  followLink.style.cursor = "pointer"
  followLink.style.textDecoration = "underline"
  followLink.style.textUnderlineOffset = "2px"
  if (onOpen) {
    followLink.addEventListener("click", (e) => {
      e.preventDefault()
      e.stopPropagation()
      onOpen(text)
      removeLinkPopup()
    })
  }
  popup.appendChild(followLink)

  const shortcutHint = document.createElement("span")
  shortcutHint.style.opacity = "0.5"
  shortcutHint.style.fontSize = "11px"
  shortcutHint.style.marginLeft = "4px"
  shortcutHint.innerText = `(${getModifierKeyName()} + click)`
  popup.appendChild(shortcutHint)

  const elementAtCursor = document.elementFromPoint(clientX, clientY)
  let terminalElement = elementAtCursor?.closest(".xterm") ?? null

  if (!terminalElement) {
    terminalElement = document.querySelector(".xterm") as HTMLElement | null
  }

  if (!terminalElement) {
    return
  }

  let linkX = clientX
  let linkY = clientY

  if (elementAtCursor) {
    let linkElement: HTMLElement | null = elementAtCursor as HTMLElement
    while (linkElement && linkElement !== terminalElement) {
      const style = window.getComputedStyle(linkElement)
      if (style.textDecoration.includes("underline")) {
        const rect = linkElement.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          linkX = rect.left + rect.width / 2
          linkY = rect.top
          break
        }
      }
      linkElement = linkElement.parentElement
    }
  }

  terminalElement.appendChild(popup)

  const terminalRect = terminalElement.getBoundingClientRect()
  const popupRect = popup.getBoundingClientRect()
  const popupHeight = popupRect.height
  const popupWidth = popupRect.width

  let top = linkY - terminalRect.top - popupHeight - 6
  let left = linkX - terminalRect.left - popupWidth / 2

  if (top < 5) {
    top = linkY - terminalRect.top + 18
  }
  if (left + popupWidth > terminalRect.width) {
    left = terminalRect.width - popupWidth - 10
  }
  if (left < 10) {
    left = 10
  }

  popup.style.top = `${Math.max(0, top)}px`
  popup.style.left = `${Math.max(0, left)}px`

  _linkPopup = popup
}
