import { useEffect, useRef } from "react"
import { trpc } from "../../../lib/trpc"
import { matchesRootedFileChange, type RootedFileTarget } from "../../../lib/file-target"

export function useFileChangeRefresh(
  target: RootedFileTarget | null,
  refetch: () => Promise<unknown> | undefined,
) {
  const refetchRef = useRef(refetch)
  useEffect(() => {
    refetchRef.current = refetch
  }, [refetch])
  trpc.files.watchChanges.useSubscription(
    { projectPath: target?.rootPath ?? "" },
    {
      enabled: !!target,
      onData: (change) => {
        if (!matchesRootedFileChange(target, change.filename)) return
        const pending = refetchRef.current()
        if (!pending) return
        void pending.catch(() => {
          console.warn("[File preview] Failed to refresh changed file")
        })
      },
    },
  )
}
