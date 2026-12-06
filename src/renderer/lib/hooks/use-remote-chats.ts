import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query"
import { useAtom, useAtomValue } from "jotai"
import { useCallback, useEffect } from "react"
import { selectedTeamIdAtom } from "../atoms"
import { remoteApi, type RemoteChat, type RemoteChatWithSubChats } from "../remote-api"

function refreshRemoteChatQueries(queryClient: QueryClient, ...keys: QueryKey[]): void {
  void Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))).catch(
    () => {
      console.warn("[Remote chats] Cache refresh failed")
    },
  )
}

export function useUserTeams(enabled: boolean = true) {
  const [teamId, setTeamId] = useAtom(selectedTeamIdAtom)

  const query = useQuery({
    queryKey: ["user-teams"],
    queryFn: () => remoteApi.getTeams(),
    staleTime: 5 * 60 * 1000,
    gcTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    enabled,
    retry: 1,
  })

  useEffect(() => {
    if (query.status !== "success" || !query.data) return

    if (query.data.length > 0) {
      if (!teamId) {
        setTeamId(query.data[0].id)
        return
      }

      const teamExists = query.data.some((t) => t.id === teamId)
      if (!teamExists) {
        console.log("[useUserTeams] Cached teamId not found, resetting to first team")
        setTeamId(query.data[0].id)
      }
    } else {
      if (teamId) {
        console.log("[useUserTeams] User has no teams, clearing teamId")
        setTeamId(null)
      }
    }
  }, [query.status, query.data, teamId, setTeamId])

  return query
}

export function useRemoteChats() {
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useQuery({
    queryKey: ["remote-chats", teamId],
    queryFn: () => remoteApi.getAgentChats(teamId!),
    enabled: !!teamId,
    staleTime: 30 * 1000,
    gcTime: 30 * 60 * 1000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    placeholderData: (prev) => prev,
  })
}

export function useRemoteChat(chatId: string | null) {
  return useQuery({
    queryKey: ["remote-chat", chatId],
    queryFn: () => remoteApi.getAgentChat(chatId!),
    enabled: !!chatId,
    staleTime: 60 * 1000,
    gcTime: 30 * 60 * 1000,
  })
}

export function usePrefetchRemoteChat() {
  const queryClient = useQueryClient()

  return useCallback(
    (chatId: string) => {
      void queryClient
        .prefetchQuery({
          queryKey: ["remote-chat", chatId],
          queryFn: () => remoteApi.getAgentChat(chatId),
          staleTime: 60 * 1000,
        })
        .catch(() => console.warn("[Remote chats] Prefetch failed"))
    },
    [queryClient],
  )
}

export function useRemoteArchivedChats() {
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useQuery({
    queryKey: ["remote-archived-chats", teamId],
    queryFn: () => remoteApi.getArchivedChats(teamId!),
    enabled: !!teamId,
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  })
}

export function useArchiveRemoteChat() {
  const queryClient = useQueryClient()
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useMutation({
    mutationFn: (chatId: string) => remoteApi.archiveChat(chatId),
    onSuccess: () => {
      refreshRemoteChatQueries(
        queryClient,
        ["remote-chats", teamId],
        ["remote-archived-chats", teamId],
      )
    },
  })
}

export function useArchiveRemoteChatsBatch() {
  const queryClient = useQueryClient()
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useMutation({
    mutationFn: (chatIds: string[]) => remoteApi.archiveChatsBatch(chatIds),
    onSuccess: () => {
      refreshRemoteChatQueries(
        queryClient,
        ["remote-chats", teamId],
        ["remote-archived-chats", teamId],
      )
    },
  })
}

export function useRestoreRemoteChat() {
  const queryClient = useQueryClient()
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useMutation({
    mutationFn: (chatId: string) => remoteApi.restoreChat(chatId),
    onSuccess: () => {
      refreshRemoteChatQueries(
        queryClient,
        ["remote-chats", teamId],
        ["remote-archived-chats", teamId],
      )
    },
  })
}

export function useRenameRemoteSubChat() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ subChatId, name }: { subChatId: string; name: string }) =>
      remoteApi.renameSubChat(subChatId, name),
    onSuccess: () => {
      refreshRemoteChatQueries(queryClient, ["remote-chat"])
    },
  })
}

export function useRenameRemoteChat() {
  const queryClient = useQueryClient()
  const teamId = useAtomValue(selectedTeamIdAtom)

  return useMutation({
    mutationFn: ({ chatId, name }: { chatId: string; name: string }) =>
      remoteApi.renameChat(chatId, name),
    onSuccess: () => {
      refreshRemoteChatQueries(queryClient, ["remote-chats", teamId], ["remote-chat"])
    },
  })
}
