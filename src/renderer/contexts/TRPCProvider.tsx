import { getQueryKey } from "@trpc/react-query"
import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { trpc, trpcClient } from "../lib/trpc"

interface TRPCProviderProps {
  children: React.ReactNode
}

let globalQueryClient: QueryClient | null = null

export function getQueryClient(): QueryClient | null {
  return globalQueryClient
}

export function TRPCProvider({ children }: TRPCProviderProps) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 5000,
          gcTime: 60_000,
          refetchOnWindowFocus: false,
          networkMode: "always",
          retry: false,
        },
        mutations: {
          networkMode: "always",
          retry: false,
        },
      },
    })
    globalQueryClient = client
    return client
  })

  useEffect(() => {
    return window.desktopApi?.onAgentActivityInvalidated?.(({ chatId, runId }) => {
      void Promise.all([
        queryClient.invalidateQueries({
          queryKey: getQueryKey(trpc.agentActivity.list, { chatId }, "query"),
        }),
        queryClient.invalidateQueries({
          queryKey: getQueryKey(trpc.agentActivity.list, { runId }, "query"),
        }),
        queryClient.invalidateQueries({
          queryKey: getQueryKey(trpc.agentActivity.replayRun, { runId }, "query"),
        }),
      ]).catch(() => console.warn("Could not refresh agent activity"))
    })
  }, [queryClient])

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  )
}
