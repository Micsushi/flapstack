/**
 * Parse OSC 7 sequences to extract current working directory.
 * Format: \x1b]7;file://hostname/path\x07 or \x1b]7;file://hostname/path\x1b\\
 *
 * @param data - Terminal output data
 * @returns The parsed cwd path or null if not found
 */
export function parseCwd(data: string): string | null {
  const osc7Pattern = /\x1b\]7;file:\/\/[^\/]*([^\x07\x1b]+)(?:\x07|\x1b\\)/g

  let match: RegExpExecArray | null
  let lastCwd: string | null = null

  while ((match = osc7Pattern.exec(data)) !== null) {
    if (match[1]) {
      try {
        lastCwd = decodeURIComponent(match[1])
      } catch {
        lastCwd = match[1]
      }
    }
  }

  return lastCwd
}
