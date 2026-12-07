import { and, count, desc, eq, exists, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm"
import { createHash } from "node:crypto"
import { resolve } from "node:path"
import type {
  InventoryGroup,
  InventoryRow,
  WorkspaceInventory,
} from "../../../shared/workspace-inventory"
import {
  agentRuns,
  attachments,
  chats,
  checkpoints,
  getDatabase,
  projects,
  tasks,
  visualArtifactLinks,
  visualArtifacts,
  voiceArtifacts,
} from "../db"
import { gitCache } from "../git/cache"
import { assertRegisteredFilesystemRoot } from "../git/security/path-validation"
import { readProviderModelCacheMetadata } from "../harness/opencode-sidecar/models"
import { terminalManager } from "../terminal/manager"
import { readWorkspaceGit } from "./git"

const limit = 50
const terminalScanLimit = 256
type InventoryHost = { fingerprint: string; label: string; endpoint: string; connected: boolean }

export async function scanWorkspaceInventory(
  projectId: string,
  signal: AbortSignal,
  readPairedHosts: () => InventoryHost[] | Promise<InventoryHost[]>,
) {
  signal.throwIfAborted()
  const db = getDatabase()
  const project = db
    .select({ name: projects.name, path: projects.path })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project) throw new Error("Project is unavailable.")
  const observedAt = Date.now()
  const groups: InventoryGroup[] = []
  const row = (values: Omit<InventoryRow, "observedAt">): InventoryRow => ({
    observedAt,
    ...values,
  })
  const add = (name: string, consequence: string, rows: InventoryRow[], limitation?: string) => {
    const bounded = rows.slice(0, limit)
    groups.push({
      name,
      consequence,
      rows: bounded,
      limitation:
        rows.length > limit
          ? [limitation, "Showing the first 50 results."].filter(Boolean).join(" ")
          : limitation,
    })
  }
  const projectChats = db
    .select({
      id: chats.id,
      name: chats.name,
      path: chats.worktreePath,
      updatedAt: chats.updatedAt,
      archivedAt: chats.archivedAt,
      pinnedAt: chats.pinnedAt,
    })
    .from(chats)
    .where(eq(chats.projectId, projectId))
    .orderBy(desc(chats.updatedAt), chats.id)
    .limit(limit + 1)
    .all()
  const chatIds = projectChats.map((chat) => chat.id)
  const activeIds = new Set(
    chatIds.length
      ? db
          .selectDistinct({ id: agentRuns.chatId })
          .from(agentRuns)
          .where(
            and(
              inArray(agentRuns.chatId, chatIds),
              inArray(agentRuns.status, ["pending", "running"]),
            ),
          )
          .all()
          .map(({ id }) => id)
      : [],
  )
  let sharedCheckout: string | undefined
  try {
    const root = assertRegisteredFilesystemRoot(project.path)
    if (root.deviceId !== null && root.inodeId !== null && root.path === root.canonicalPath) {
      sharedCheckout = root.canonicalPath
    }
  } catch {
    sharedCheckout = undefined
  }
  const terminals = terminalManager.getInventorySessions(sharedCheckout, terminalScanLimit)
  const terminalOwners = new Map(
    terminals.sessions.length
      ? db
          .select({ id: chats.id, path: chats.worktreePath })
          .from(chats)
          .where(
            and(
              eq(chats.projectId, projectId),
              inArray(chats.id, [
                ...new Set(terminals.sessions.map(({ workspaceId }) => workspaceId)),
              ]),
            ),
          )
          .all()
          .map(({ id, path }) => [id, path] as const)
      : [],
  )
  const projectTerminals = terminals.sessions.filter(({ workspaceId }) =>
    terminalOwners.has(workspaceId),
  )
  const activeTerminalPaths = new Set<string>()
  for (const terminal of projectTerminals) {
    if (!terminal.isAlive) continue
    activeIds.add(terminal.workspaceId)
    const path = terminalOwners.get(terminal.workspaceId)
    if (path) activeTerminalPaths.add(path)
  }
  const terminalRows = projectTerminals.slice(0, limit + 1).map((entry) =>
    row({
      id: createHash("sha256").update(entry.paneId).digest("hex").slice(0, 24),
      target: entry.shared ? "Shared terminal" : "Chat terminal",
      owner: entry.shared
        ? `Chat ${entry.workspaceId} · shared checkout`
        : `Chat ${entry.workspaceId}`,
      status: entry.isAlive ? "Active" : "Unverified",
      changedAt: entry.lastActive,
      evidence: entry.isAlive
        ? entry.shared
          ? "Live shell started at the verified project checkout."
          : "Live shell in this chat's scope."
        : "Shell no longer reported live. Process cleanup and retained history were not verified.",
    }),
  )
  add(
    "Chats",
    "Removal could erase chat history and drafts.",
    projectChats.map((chat) => {
      const protectedChat = activeIds.has(chat.id) || Boolean(chat.pinnedAt) || !chat.archivedAt
      return row({
        id: chat.id,
        target: chat.name ?? "Untitled chat",
        owner: project.name,
        status: protectedChat ? "Active" : terminals.incomplete ? "Unverified" : "Review",
        changedAt: chat.updatedAt?.getTime(),
        evidence: activeIds.has(chat.id)
          ? "Running or pending work."
          : chat.pinnedAt
            ? "Pinned."
            : chat.archivedAt
              ? terminals.incomplete
                ? "Archived chat. Terminal ownership could not be fully checked."
                : "Archived chat. Other references need revalidation."
              : "Unarchived chat.",
      })
    }),
  )
  add(
    "Terminals",
    "Removal could stop a shell and lose terminal history.",
    terminalRows,
    terminals.incomplete
      ? "Only the first 256 tracked sessions were checked. Other terminal ownership is unknown."
      : "Sessions still tracked by this desktop. Shared scopes require the verified project checkout. Recovered history is outside this view.",
  )

  const artifacts = db
    .select({
      id: visualArtifacts.id,
      linkedChat: visualArtifacts.chatId,
      task: visualArtifacts.taskId,
      archivedAt: visualArtifacts.archivedAt,
      createdAt: visualArtifacts.createdAt,
      retainedUntil: visualArtifacts.retainedUntil,
      bytes: visualArtifacts.byteLength,
    })
    .from(visualArtifacts)
    .where(eq(visualArtifacts.projectId, projectId))
    .orderBy(desc(visualArtifacts.createdAt), visualArtifacts.id)
    .limit(limit + 1)
    .all()
  const linkedArtifacts = new Set(
    artifacts.length
      ? db
          .selectDistinct({ id: visualArtifactLinks.artifactId })
          .from(visualArtifactLinks)
          .where(
            inArray(
              visualArtifactLinks.artifactId,
              artifacts.map(({ id }) => id),
            ),
          )
          .all()
          .map(({ id }) => id)
      : [],
  )
  add(
    "Artifacts",
    "Removal could remove a capture used by a chat or task.",
    artifacts.map((artifact) => {
      const protectedArtifact =
        artifact.linkedChat ||
        artifact.task ||
        linkedArtifacts.has(artifact.id) ||
        !artifact.archivedAt ||
        (artifact.retainedUntil ?? 0) > observedAt
      return row({
        id: artifact.id,
        target: `Visual capture ${artifact.id}`,
        owner: project.name,
        status: protectedArtifact ? "Active" : "Unverified",
        changedAt: artifact.createdAt,
        bytes: artifact.bytes,
        evidence: protectedArtifact
          ? "Retained, linked or unarchived capture."
          : "Disk bytes and other links have not been verified.",
      })
    }),
    "Visual capture metadata only. Disk verification is unavailable.",
  )

  const voiceAudio = db
    .select({
      id: voiceArtifacts.id,
      chatId: chats.id,
      createdAt: voiceArtifacts.createdAt,
      bytes: voiceArtifacts.byteLength,
    })
    .from(voiceArtifacts)
    .innerJoin(chats, eq(chats.id, voiceArtifacts.chatId))
    .where(and(eq(chats.projectId, projectId), isNotNull(voiceArtifacts.audioPath)))
    .orderBy(desc(voiceArtifacts.createdAt), voiceArtifacts.id)
    .limit(limit + 1)
    .all()
  add(
    "Voice history",
    "Removal could make recordings or generated speech unavailable for playback.",
    voiceAudio.map((artifact) =>
      row({
        id: artifact.id,
        target: "Voice audio",
        owner: `Chat ${artifact.chatId}`,
        status: "Unverified",
        changedAt: artifact.createdAt?.getTime(),
        bytes: artifact.bytes,
        evidence: "Voice history records audio for this chat. The file was not checked.",
      }),
    ),
    "Audio metadata linked to a chat in this project. Voice history without a verified project chat is outside this view.",
  )

  const attachmentRows = db
    .select({
      id: attachments.id,
      chatId: chats.id,
      taskId: tasks.id,
      createdAt: attachments.createdAt,
      bytes: attachments.byteLength,
    })
    .from(attachments)
    .innerJoin(chats, eq(chats.id, attachments.chatId))
    .leftJoin(tasks, eq(tasks.id, attachments.taskId))
    .where(
      and(
        eq(chats.projectId, projectId),
        or(isNull(attachments.taskId), eq(tasks.projectId, projectId)),
      ),
    )
    .orderBy(desc(attachments.createdAt), attachments.id)
    .limit(limit + 1)
    .all()
  add(
    "Attachments",
    "Removal could make a file or pasted text unavailable in a chat or task.",
    attachmentRows.map((attachment) =>
      row({
        id: attachment.id,
        target: "Attachment",
        owner: attachment.taskId
          ? `Chat ${attachment.chatId} · Task ${attachment.taskId}`
          : `Chat ${attachment.chatId}`,
        status: "Unverified",
        changedAt: attachment.createdAt?.getTime(),
        bytes: attachment.bytes ?? undefined,
        evidence: "The saved owner links were verified. Attachment contents were not checked.",
      }),
    ),
    "Attachments without verified owner links in this project are outside this view.",
  )

  const runCheckpoints = db
    .select({
      id: checkpoints.id,
      runId: agentRuns.id,
      chatId: chats.id,
      kind: checkpoints.kind,
      createdAt: checkpoints.createdAt,
    })
    .from(checkpoints)
    .innerJoin(agentRuns, eq(agentRuns.id, checkpoints.runId))
    .innerJoin(chats, eq(chats.id, agentRuns.chatId))
    .where(
      and(
        eq(chats.projectId, projectId),
        ne(agentRuns.permissionMode, "read-only"),
        isNotNull(checkpoints.worktreePath),
        or(
          and(eq(checkpoints.kind, "before"), eq(agentRuns.beforeCheckpointId, checkpoints.id)),
          and(eq(checkpoints.kind, "after"), eq(agentRuns.afterCheckpointId, checkpoints.id)),
        ),
      ),
    )
    .orderBy(desc(checkpoints.createdAt), checkpoints.id)
    .limit(limit + 1)
    .all()
  add(
    "Run checkpoints",
    "Removal could prevent restoring a checkout to the state captured for a run.",
    runCheckpoints.map((checkpoint) =>
      row({
        id: checkpoint.id,
        target: checkpoint.kind === "before" ? "Before-run checkpoint" : "After-run checkpoint",
        owner: `Chat ${checkpoint.chatId} · Run ${checkpoint.runId}`,
        status: "Unverified",
        changedAt: checkpoint.createdAt?.getTime(),
        evidence: "The saved run links to this checkpoint. Recovery data was not checked.",
      }),
    ),
    "Saved checkout checkpoints linked by runs in this project. Restore availability is unknown.",
  )

  const cache = Object.values(gitCache.getStats()).reduce(
    (total, stats) => ({
      entries: total.entries + stats.entries,
      bytes: total.bytes + stats.sizeBytes,
    }),
    { entries: 0, bytes: 0 },
  )
  const cacheRows = [
    row({
      id: "git-cache",
      target: "Git metadata cache",
      owner: "Flapstack · shared across projects",
      status: "Unverified",
      bytes: cache.bytes,
      evidence: `${cache.entries} in-memory entries. Per-project ownership is unavailable.`,
    }),
  ]
  const modelCache = await readProviderModelCacheMetadata()
  signal.throwIfAborted()
  if (modelCache) {
    cacheRows.push({
      id: "opencode-model-cache",
      target: "OpenCode model catalog cache",
      owner: "Flapstack profile · shared across projects",
      status: "Unverified",
      evidence: "Size and last write time of the profile cache. Current use is unknown.",
      ...modelCache,
    })
  }
  add(
    "Caches",
    "Clearing cached metadata could slow subsequent reads.",
    cacheRows,
    "Other disk and provider caches are unavailable.",
  )
  const remoteConsequence = "Removing a connection could interrupt work on its host."
  try {
    const hosts = await readPairedHosts()
    signal.throwIfAborted()
    add(
      "Paired computers",
      remoteConsequence,
      hosts.map((host) =>
        row({
          id: host.fingerprint,
          target: `${host.label} · ${host.endpoint}`,
          owner: "Flapstack · paired computer",
          status: host.connected ? "Active" : "Unverified",
          evidence: host.connected
            ? "This desktop has a current connection. Activity on the paired computer is unknown."
            : "Paired identity recorded. Current connection and workspace activity are unknown.",
        }),
      ),
      "Saved pairings and this desktop's connection state. Scanning does not contact paired computers.",
    )
  } catch {
    signal.throwIfAborted()
    add("Paired computers", remoteConsequence, [], "Paired computer records are unavailable.")
  }

  try {
    const registration = assertRegisteredFilesystemRoot(project.path)
    const git = await readWorkspaceGit(registration.canonicalPath, signal)
    signal.throwIfAborted()
    const current = assertRegisteredFilesystemRoot(project.path)
    if (
      current.canonicalPath !== registration.canonicalPath ||
      current.deviceId !== registration.deviceId ||
      current.inodeId !== registration.inodeId
    )
      throw new Error("Project checkout changed during the scan.")
    const windows = process.platform === "win32"
    const worktreeKey = (path: string) =>
      windows ? resolve(path).replaceAll("\\", "/") : resolve(path)
    const displayedPaths = git.worktrees.slice(0, limit + 1).map(({ path }) => worktreeKey(path))
    const taskPath = windows
      ? sql<string | null>`replace(${tasks.primaryWorktreePath}, char(92), '/')`
      : sql<string | null>`${tasks.primaryWorktreePath}`
    const chatPath = windows
      ? sql<string | null>`replace(${chats.worktreePath}, char(92), '/')`
      : sql<string | null>`${chats.worktreePath}`
    const taskOwners = db
      .select({ id: sql<string>`min(${tasks.id})`, path: taskPath, references: count() })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), inArray(taskPath, displayedPaths)))
      .groupBy(taskPath)
      .all()
    const activeRun = db
      .select({ present: sql`1` })
      .from(agentRuns)
      .where(and(eq(agentRuns.chatId, chats.id), inArray(agentRuns.status, ["pending", "running"])))
    const chatOwners = db
      .select({
        id: sql<string>`min(${chats.id})`,
        path: chatPath,
        references: count(),
        active: sql<number>`max(case when ${chats.archivedAt} is null or ${chats.pinnedAt} is not null
          or ${exists(activeRun)} then 1 else 0 end)`,
      })
      .from(chats)
      .where(and(eq(chats.projectId, projectId), inArray(chatPath, displayedPaths)))
      .groupBy(chatPath)
      .all()
    const owners = new Map<string, string>()
    const multiple = `Multiple references in ${project.name}`
    for (const task of taskOwners)
      if (task.path) owners.set(task.path, task.references === 1 ? `Task ${task.id}` : multiple)
    const activePaths = new Set([...activeTerminalPaths].map(worktreeKey))
    for (const chat of projectChats) {
      if (chat.path && activeIds.has(chat.id)) activePaths.add(worktreeKey(chat.path))
    }
    for (const chat of chatOwners) {
      if (!chat.path) continue
      owners.set(
        chat.path,
        owners.has(chat.path) || chat.references > 1 ? multiple : `Chat ${chat.id}`,
      )
      if (chat.active) activePaths.add(chat.path)
    }
    const projectCheckout = worktreeKey(registration.canonicalPath)
    const worktrees = git.worktrees.map((worktree) => {
      const path = worktreeKey(worktree.path)
      const primary = path === projectCheckout
      return row({
        id: worktree.path,
        target: worktree.path,
        owner: primary ? project.name : (owners.get(path) ?? "Unknown"),
        status: primary || worktree.locked || activePaths.has(path) ? "Active" : "Unverified",
        evidence: primary
          ? "Project checkout."
          : worktree.locked
            ? "Locked by Git."
            : worktree.prunable
              ? "Git metadata may be stale."
              : activePaths.has(path)
                ? "Referenced by active, pinned or unarchived chat."
                : "Worktree contents and active ownership were not verified.",
      })
    })
    add(
      "Worktrees",
      "Removal could erase checkout files, including untracked work.",
      worktrees,
      "Ownership uses project chat and task references for the listed paths. Checkout contents were not scanned.",
    )
    const checkedOut = new Set(git.worktrees.map((entry) => entry.branch))
    add(
      "Branches",
      "Removal could lose the reference to branch commits.",
      git.branches.map((branch) =>
        row({
          id: branch.name,
          target: branch.name,
          owner: `${project.name} · local repository`,
          status: checkedOut.has(branch.name) ? "Active" : "Unverified",
          changedAt: branch.changedAt,
          evidence: checkedOut.has(branch.name)
            ? "Checked out in a registered worktree."
            : "Merge state and branch ownership were not verified.",
        }),
      ),
      "Local branches only. Upstream state was not queried.",
    )
  } catch (error) {
    signal.throwIfAborted()
    const reason = "The registered repository could not be verified or Git exceeded its read limit."
    add("Worktrees", "Removal could erase checkout files, including untracked work.", [], reason)
    add("Branches", "Removal could lose the reference to branch commits.", [], reason)
  }
  signal.throwIfAborted()
  return { projectId, observedAt, groups } satisfies WorkspaceInventory
}
