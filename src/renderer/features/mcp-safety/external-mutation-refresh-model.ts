import {
  mergeProductMcpRendererInvalidations,
  type ProjectVaultRendererChange,
  type ProductMcpRendererInvalidation,
} from "../../../shared/product-mcp-invalidation"

type Invalidate = () => unknown | Promise<unknown>

export type ProjectVaultQueryInvalidators = {
  project: (input: { projectId: string }) => unknown | Promise<unknown>
  graph: (input: { projectId: string }) => unknown | Promise<unknown>
  notes: (input: { projectId: string }) => unknown | Promise<unknown>
  list: (input: { projectId: string }) => unknown | Promise<unknown>
  get: (input: {
    projectId: string
    sectionId: ProjectVaultRendererChange["sectionId"]
  }) => unknown | Promise<unknown>
  backups: (input: {
    projectId: string
    sectionId: ProjectVaultRendererChange["sectionId"]
  }) => unknown | Promise<unknown>
  backup: (input: {
    projectId: string
    sectionId: ProjectVaultRendererChange["sectionId"]
  }) => unknown | Promise<unknown>
  search: (input: { projectId: string }) => unknown | Promise<unknown>
}

export function createProjectVaultQueryInvalidator(
  invalidators: ProjectVaultQueryInvalidators,
): ProductMcpRendererInvalidators["projectVault"] {
  return (projectId, change) =>
    change
      ? Promise.all([
          invalidators.graph({ projectId }),
          invalidators.list({ projectId }),
          invalidators.get({ projectId, sectionId: change.sectionId }),
          invalidators.backups({ projectId, sectionId: change.sectionId }),
          invalidators.backup({ projectId, sectionId: change.sectionId }),
          invalidators.search({ projectId }),
        ])
      : Promise.all([
          invalidators.project({ projectId }),
          invalidators.graph({ projectId }),
          invalidators.notes({ projectId }),
        ])
}

export type ProductMcpRendererInvalidators = {
  projectsList: Invalidate
  projectsArchived: Invalidate
  tasksList: Invalidate
  tasksArchived: Invalidate
  task: (id: string) => unknown | Promise<unknown>
  chatsList: Invalidate
  chatsArchived: Invalidate
  chat: (id: string) => unknown | Promise<unknown>
  runsForChat: (chatId: string) => unknown | Promise<unknown>
  run: (runId: string) => unknown | Promise<unknown>
  attachmentsForChat: (chatId: string) => unknown | Promise<unknown>
  approvals: Invalidate
  audit: Invalidate
  orchestrationTask: (taskId: string) => unknown | Promise<unknown>
  chatLineage: (chatId: string) => unknown | Promise<unknown>
  projectVault: (
    projectId: string,
    change?: ProjectVaultRendererChange,
  ) => unknown | Promise<unknown>
  automations: Invalidate
  taskProposals: Invalidate
  planSources: (projectId?: string) => unknown | Promise<unknown>
  speech?: Invalidate
  chatWorkflows?: Invalidate
  providerExtensions: Invalidate
}

export function createProductMcpRendererInvalidator(
  invalidators: ProductMcpRendererInvalidators,
): (event: ProductMcpRendererInvalidation) => Promise<void> {
  return async (event) => {
    const domains = new Set(event.domains)
    const pending: Array<unknown | Promise<unknown>> = []
    if (domains.has("projects")) {
      pending.push(invalidators.projectsList(), invalidators.projectsArchived())
    }
    if (domains.has("tasks")) {
      pending.push(invalidators.tasksList(), invalidators.tasksArchived())
      pending.push(...(event.taskIds ?? []).map((id) => invalidators.task(id)))
    }
    if (domains.has("chats")) {
      pending.push(invalidators.chatsList(), invalidators.chatsArchived())
      pending.push(...(event.chatIds ?? []).map((id) => invalidators.chat(id)))
    }
    if (domains.has("runs")) {
      pending.push(...(event.chatIds ?? []).map((id) => invalidators.runsForChat(id)))
      pending.push(...(event.runIds ?? []).map((id) => invalidators.run(id)))
    }
    if (domains.has("attachments")) {
      pending.push(...(event.chatIds ?? []).map((id) => invalidators.attachmentsForChat(id)))
    }
    if (domains.has("approvals")) pending.push(invalidators.approvals())
    if (domains.has("audit")) pending.push(invalidators.audit())
    if (domains.has("orchestrations")) {
      pending.push(...(event.taskIds ?? []).map((id) => invalidators.orchestrationTask(id)))
      pending.push(...(event.chatIds ?? []).map((id) => invalidators.chatLineage(id)))
    }
    if (domains.has("vaults")) {
      const exactProjects = new Set<string>()
      for (const change of event.vaultChanges ?? []) {
        exactProjects.add(change.projectId)
        pending.push(invalidators.projectVault(change.projectId, change))
      }
      pending.push(
        ...(event.projectIds ?? [])
          .filter((id) => !exactProjects.has(id))
          .map((id) => invalidators.projectVault(id)),
      )
    }
    if (domains.has("automations")) pending.push(invalidators.automations())
    if (domains.has("task-proposals")) pending.push(invalidators.taskProposals())
    if (domains.has("plan-sources")) {
      const projectIds = event.projectIds ?? []
      if (projectIds.length === 0) pending.push(invalidators.planSources())
      else pending.push(...projectIds.map((id) => invalidators.planSources(id)))
    }
    if (domains.has("speech")) pending.push(invalidators.speech?.())
    if (domains.has("chat-workflows")) pending.push(invalidators.chatWorkflows?.())
    if (domains.has("provider-extensions")) pending.push(invalidators.providerExtensions())
    await Promise.all(pending)
  }
}

export function createProductMcpInvalidationCoalescer(
  flush: (event: ProductMcpRendererInvalidation) => void | Promise<void>,
  delayMs = 25,
): {
  push: (event: ProductMcpRendererInvalidation) => void
  flush: () => void
  dispose: () => void
} {
  let queued: ProductMcpRendererInvalidation[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const reportFailure = () => console.warn("Could not refresh data after an external operation")
  const flushQueued = () => {
    if (timer) clearTimeout(timer)
    timer = null
    const event = mergeProductMcpRendererInvalidations(queued)
    queued = []
    if (!event) return
    try {
      void Promise.resolve(flush(event)).catch(reportFailure)
    } catch {
      reportFailure()
    }
  }
  return {
    push(event) {
      queued.push(event)
      if (!timer) timer = setTimeout(flushQueued, delayMs)
    },
    flush: flushQueued,
    dispose() {
      if (timer) clearTimeout(timer)
      timer = null
      queued = []
    },
  }
}
