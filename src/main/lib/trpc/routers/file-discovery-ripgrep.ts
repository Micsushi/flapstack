import { execFile } from "node:child_process"
import { isUtf8 } from "node:buffer"
import { stat, realpath } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"

function outsideRoot(root: string, path: string): boolean {
  const local = relative(root, path)
  return local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)
}

export async function ripgrepFileHints(
  root: string,
  ignoredDirectories: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<string[]> {
  const configured = process.env.FLAPSTACK_RIPGREP_EXECUTABLE
  const candidates = configured
    ? [configured]
    : process.platform === "win32"
      ? process.env.ProgramFiles
        ? [join(process.env.ProgramFiles, "ripgrep", "rg.exe")]
        : []
      : ["/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg"]
  for (const candidate of candidates) {
    signal.throwIfAborted()
    if (!isAbsolute(candidate) || !outsideRoot(root, candidate)) continue
    const executable = await realpath(candidate).catch(() => "")
    if (!executable || !outsideRoot(root, executable)) continue
    if (process.platform === "win32" && !executable.toLowerCase().endsWith(".exe")) continue
    if (!(await stat(executable).catch(() => null))?.isFile()) continue
    const output = await new Promise<Buffer | null>((resolve) => {
      execFile(
        executable,
        [
          "--files",
          "--null",
          "--no-config",
          "--no-ignore",
          "--hidden",
          "--threads",
          "1",
          ...[...ignoredDirectories].flatMap((name) => ["--glob", `!**/${name}/**`]),
          "--",
          ".",
        ],
        {
          cwd: root,
          shell: false,
          windowsHide: true,
          encoding: "buffer",
          maxBuffer: 1024 * 1024,
          timeout: 1000,
          signal,
        },
        (error, stdout) => resolve(error ? null : stdout),
      )
    })
    if (!output || !isUtf8(output) || output.at(-1) !== 0) return []
    const paths = output.toString("utf8").split("\0")
    paths.pop()
    return paths.length <= 20_000 ? paths : []
  }
  return []
}
