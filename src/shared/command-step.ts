function fileName(path: string) {
  return path.split(/[\\/]/).at(-1)
}

function searchStep(searching: string, term: string | undefined, scope = " files") {
  // The quantifiers already catch .*, .+, and .? while plain dots keep filenames readable.
  if (!term || term.length > 72 || /[\\*+?()[\]{}^$]/.test(term)) return `${searching} files`
  const alternatives = term.split("|").map((word) => word.trim())
  if (alternatives.length > 3 || alternatives.some((word) => !word)) return `${searching} files`
  const quoted = alternatives.map((word) => `‘${word}’`)
  const words =
    quoted.length === 3 ? `${quoted[0]}, ${quoted[1]}, or ${quoted[2]}` : quoted.join(" or ")
  return `${searching}${quoted.length > 1 ? " files" : scope} for ${words}`
}

export function formatSavedCommandStep(step: string, running: boolean) {
  const searching = running ? "Searching" : "Searched"
  const search = /^(?:Searched|Searching)( files)?(?: for (.+))?$/.exec(step)
  if (!search) return step
  const label = search[2]
  const term = /^‘(.+)’$/.exec(label ?? "")
  if (term && (term[1].includes("|") || !/’(?:,| or) /.test(term[1])))
    return searchStep(searching, term[1], search[1] ?? "")
  return `${searching}${search[1] ?? ""}${search[2] ? ` for ${search[2]}` : ""}`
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
    return searchStep(searching, typeof action.query === "string" ? action.query : undefined, "")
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
    return searchStep(searching, term)
  }
  if (/^(?:ls|dir|Get-ChildItem|find\s|rg\s+--files)\b/i.test(shell))
    return running ? "Listing files" : "Listed files"
  const operation = /^(git|npm|pnpm|yarn|bun|cargo|go|dotnet|pytest)\b(?: +([\w:-]+))?/i.exec(shell)
  if (operation) return `${runningLabel} ${operation[0]}`
  if (shell && /^[\w.-]+(?: |$)/.test(shell)) return `${runningLabel} ${shell.split(/\s+/, 1)[0]}`
  return `${runningLabel} a shell command`
}
