export function nativeAbiMarker({
  target,
  nodeAbi,
  electronVersion,
  nativeModuleVersions,
  nodeHeaderTarget,
}) {
  const modules = Object.entries(nativeModuleVersions)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, version]) => `${name}@${version}`)
    .join(",")
  return target === "node"
    ? `node-${nodeAbi}-h${nodeHeaderTarget || "runtime"}-${modules}`
    : `electron-${electronVersion || "unknown"}-${modules}`
}
