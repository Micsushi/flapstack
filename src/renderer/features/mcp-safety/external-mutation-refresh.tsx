import { useEffect } from "react"
import {
  createProjectVaultQueryInvalidator,
  createProductMcpInvalidationCoalescer,
  createProductMcpRendererInvalidator,
} from "./external-mutation-refresh-model"
import { trpc } from "../../lib/trpc"

export function McpExternalMutationRefreshBridge() {
  const utils = trpc.useUtils()

  useEffect(() => {
    if (!window.desktopApi?.onProductMcpInvalidation) return
    const invalidate = createProductMcpRendererInvalidator({
      projectsList: () => utils.projects.list.invalidate(),
      projectsArchived: () =>
        Promise.all([
          utils.projects.listArchived.invalidate(),
          utils.chats.archiveSummary.invalidate(),
        ]),
      tasksList: () =>
        Promise.all([
          utils.tasks.list.invalidate(),
          utils.tasks.board.invalidate(),
          utils.projectRecords.list.invalidate(),
          utils.projectRecords.read.invalidate(),
        ]),
      tasksArchived: () =>
        Promise.all([
          utils.tasks.listArchived.invalidate(),
          utils.chats.archiveSummary.invalidate(),
        ]),
      task: (id) => utils.tasks.get.invalidate({ id }),
      chatsList: () => utils.chats.list.invalidate(),
      chatsArchived: () =>
        Promise.all([
          utils.chats.listArchived.invalidate(),
          utils.chats.archiveSummary.invalidate(),
        ]),
      chat: (id) =>
        Promise.all([
          utils.chats.get.invalidate({ id }),
          utils.chats.getMetadata.invalidate({ id }),
          utils.chats.getTranscript.invalidate({ chatId: id }),
          utils.diffAnnotations.list.invalidate({ chatId: id }),
        ]),
      runsForChat: (chatId) => utils.runs.listByChat.invalidate({ chatId }),
      run: (runId) => utils.runs.get.invalidate({ runId }),
      attachmentsForChat: (chatId) => utils.attachments.listByChat.invalidate({ chatId }),
      approvals: () => utils.appControl.listPendingApprovals.invalidate(),
      audit: () => utils.appControl.listAuditLog.invalidate(),
      orchestrationTask: (taskId) =>
        Promise.all([
          utils.spawnedAgents.getTaskOverview.invalidate({ taskId }),
          utils.spawnedAgents.getLineage.invalidate({ taskId }),
          utils.savedWorkspaces.getOperation.invalidate(),
        ]),
      chatLineage: (chatId) => utils.spawnedAgents.previewLineage.invalidate({ chatId }),
      projectVault: createProjectVaultQueryInvalidator({
        graph: ({ projectId }) => utils.projectVaults.getGraph.invalidate({ projectId }),
        notes: () => utils.projectVaults.readNote.invalidate(),
        project: ({ projectId }) =>
          Promise.all([
            utils.projectVaults.listSections.invalidate({ projectId }),
            utils.projectVaults.readSection.invalidate({ projectId }),
            utils.projectVaults.listBackups.invalidate({ projectId }),
            utils.projectVaults.readBackup.invalidate({ projectId }),
            utils.projectVaults.search.invalidate({ projectId }),
          ]),
        list: (input) => utils.projectVaults.listSections.invalidate(input),
        get: (input) => utils.projectVaults.readSection.invalidate(input),
        backups: (input) => utils.projectVaults.listBackups.invalidate(input),
        backup: (input) => utils.projectVaults.readBackup.invalidate(input),
        search: (input) => utils.projectVaults.search.invalidate(input),
      }),
      automations: () => utils.automations.invalidate(),
      taskProposals: () => utils.taskProposals.invalidate(),
      planSources: (projectId) =>
        projectId
          ? Promise.all([
              utils.planSources.refresh.invalidate({ projectId }),
              utils.planSources.sourceLinks.invalidate({ projectId }),
            ])
          : utils.planSources.invalidate(),
      providerExtensions: () => utils.providerExtensions.invalidate(),
    })
    const coalescer = createProductMcpInvalidationCoalescer(invalidate)
    const unsubscribe = window.desktopApi.onProductMcpInvalidation(coalescer.push)
    return () => {
      unsubscribe()
      coalescer.dispose()
    }
  }, [utils])

  return null
}
