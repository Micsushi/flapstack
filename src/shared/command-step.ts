function fileName(path: string) {
  return path.split(/[\\/]/).at(-1)
}

export function commandStep(
  command: string,
  running: boolean,
  actions: readonly { type?: unknown; path?: unknown; query?: unknown }[] = [],
) {
  const reading = running ? "Reading" : "Read"
  const searching = running ? "Searching" : "Searched"
  const runningLabel = running ? "Running" : "Ran"
  const action = (Array.isArray(actions) ? actions : []).find(
    ({ type }) => type === "read" || type === "search" || type === "listFiles",
  )
  if (action?.type === "read" && typeof action.path === "string")
    return `${reading} ${fileName(action.path)}`
  if (action?.type === "search")
    return typeof action.query === "string" && action.query.length <= 72
      ? `${searching} for ‘${action.query}’`
      : `${searching} files`
  if (action?.type === "listFiles") return running ? "Listing files" : "Listed files"

  const shell = command
    .trim()
    .replace(
      /^(?:"[^"]*(?:pwsh|powershell)(?:\.exe)?"|(?:pwsh|powershell)(?:\.exe)?|"\[redacted-path\]")\s+-(?:Command|c)\s+["']?/i,
      "",
    )
  const read =
    /^(?:Get-Content|type|cat|head|tail)\s+(?:(?:-(?:LiteralPath|Path|Raw|TotalCount|Tail)|-n|\d+)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;|&"']+))/i.exec(
      shell,
    )
  const file = read?.[1] ?? read?.[2] ?? read?.[3]
  if (file && !file.includes("[redacted")) return `${reading} ${fileName(file)}`
  if (/\b(?:rg|grep|Select-String)\b/i.test(shell)) {
    const query =
      /(?:-Pattern\s+|(?:rg|grep)\s+)(?:-[\w-]+\s+)*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/i.exec(shell)
    const term = query?.[1] ?? query?.[2]
    return term && term.length <= 72 && !term.includes("[redacted")
      ? `${searching} files for ‘${term}’`
      : `${searching} files`
  }
  if (/^(?:ls|dir|Get-ChildItem|find\s|rg\s+--files)\b/i.test(shell))
    return running ? "Listing files" : "Listed files"
  const operation = /^(git|npm|pnpm|yarn|bun|cargo|go|dotnet|pytest)\b(?: +([\w:-]+))?/i.exec(shell)
  if (operation) return `${runningLabel} ${operation[0]}`
  if (shell && /^[\w.-]+(?: |$)/.test(shell)) return `${runningLabel} ${shell.split(/\s+/, 1)[0]}`
  return `${runningLabel} a shell command`
}
