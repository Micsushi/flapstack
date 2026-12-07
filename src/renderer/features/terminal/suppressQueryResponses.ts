import type { Terminal as XTerm } from "xterm"

// Why: Some PTYs echo xterm's automatic capability replies back as visible garbage.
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
