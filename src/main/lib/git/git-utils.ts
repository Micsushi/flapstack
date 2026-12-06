export function isUpstreamMissingError(message: string): boolean {
  return (
    message.includes("no such ref was fetched") ||
    message.includes("no tracking information") ||
    message.includes("couldn't find remote ref")
  )
}
