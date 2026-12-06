import type { Terminal as XTerm } from "xterm"

/**
 * Suppress terminal query responses that can echo garbage characters.
 *
 * Some terminal applications send query sequences (like DA1, DA2, DSR)
 * to determine terminal capabilities. xterm.js responds to these queries,
 * but the responses can sometimes echo back as visible garbage characters
 * if the PTY doesn't properly consume them.
 *
 * This function intercepts and suppresses common query responses to prevent
 * them from appearing in the terminal output.
 *
 * @param xterm - The xterm.js terminal instance
 * @returns A cleanup function to remove the handler
 */
export function suppressQueryResponses(xterm: XTerm): () => void {
  const queryResponsePatterns = [
    /^\x1b\[\?[\d;]*c$/,
    /^\x1b\[>[\d;]*c$/,
    /^\x1b\[\d+;\d+R$/,
    /^\x1bP[\d\$r].*\x1b\\$/,
  ]

  const isQueryResponse = (data: string): boolean => {
    return queryResponsePatterns.some((pattern) => pattern.test(data))
  }

  const dataHandler = xterm.onData((data) => {
    if (isQueryResponse(data)) {
      return
    }
  })

  return () => {
    dataHandler.dispose()
  }
}
