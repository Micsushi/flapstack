import { and, desc, eq, inArray } from "drizzle-orm"
import { resolve } from "node:path"
import type {
  InventoryGroup,
  InventoryRow,
  WorkspaceInventory,
} from "../../../shared/workspace-inventory"
import {
  agentRuns,
  chats,
  getDatabase,
  projects,
  tasks,
  visualArtifactLinks,
  visualArtifacts,
} from "../db"
import { gitCache } from "../git/cache"
import { assertRegisteredFilesystemRoot } from "../git/security/path-validation"
import { terminalManager } from "../terminal/manager"
import { readWorkspaceGit } from "./git"

const limit = 50

export async function scanWorkspaceInventory(
  projectId: string,
  signal: AbortSignal,
  readPairedHosts: () => Promise<Array<{ fingerprint: string; label: string; endpoint: string }>>,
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
  const terminals = projectChats.flatMap((chat) =>
    terminalManager
      .getSessionsByScopeKey(`ws:${chat.id}`)
      .map((session) => ({ ...session, chatId: chat.id })),
  )
  for (const terminal of terminals) activeIds.add(terminal.chatId)
  const terminalRows = terminals.map((entry) =>
    row({
      id: entry.paneId,
      target: entry.cwd,
      owner: `Chat ${entry.chatId}`,
      status: "Active",
      changedAt: entry.lastActive,
      evidence: "Live terminal owned by this chat.",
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
        status: protectedChat ? "Active" : "Review",
        changedAt: chat.updatedAt?.getTime(),
        evidence: activeIds.has(chat.id)
          ? "Running or pending work."
          : chat.pinnedAt
            ? "Pinned."
            : chat.archivedAt
              ? "Archived chat. Other references need revalidation."
              : "Unarchived chat.",
      })
    }),
  )
  add(
    "Terminals",
    "Removal could stop a shell and lose terminal history.",
    terminalRows,
    "Only live chat-scoped terminals are listed. Shared, exited and unverified sessions are outside this view.",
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
    "Visual capture metadata only. Other artifact types and disk verification are unavailable.",
  )

  const cache = Object.values(gitCache.getStats()).reduce(
    (total, stats) => ({
      entries: total.entries + stats.entries,
      bytes: total.bytes + stats.sizeBytes,
    }),
    { entries: 0, bytes: 0 },
  )
  add(
    "Caches",
    "Clearing cached metadata could slow subsequent reads.",
    [
      row({
        id: "git-cache",
        target: "Git metadata cache",
        owner: "Flapstack · shared across projects",
        status: "Unverified",
        bytes: cache.bytes,
        evidence: `${cache.entries} in-memory entries. Per-project ownership is unavailable.`,
      }),
    ],
    "Disk and provider caches are unavailable.",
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
          status: "Unverified",
          evidence:
            "Paired identity recorded. Current connection and workspace activity are unknown.",
        }),
      ),
      "Pairing records only. This scan does not contact remote computers.",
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
    const registeredTasks = db
      .select({ id: tasks.id, path: tasks.primaryWorktreePath })
      .from(tasks)
      .where(eq(tasks.projectId, projectId))
      .limit(limit + 1)
      .all()
    const owners = new Map<string, string>()
    for (const task of registeredTasks)
      if (task.path) owners.set(resolve(task.path), `Task ${task.id}`)
    for (const chat of projectChats)
      if (chat.path) {
        const key = resolve(chat.path)
        owners.set(
          key,
          owners.has(key) ? `Multiple references in ${project.name}` : `Chat ${chat.id}`,
        )
      }
    const activePaths = new Set(
      projectChats.flatMap((chat) =>
        chat.path && (!chat.archivedAt || chat.pinnedAt || activeIds.has(chat.id))
          ? [resolve(chat.path)]
          : [],
      ),
    )
    const worktrees = git.worktrees.map((worktree) => {
      const path = resolve(worktree.path)
      const primary = path === resolve(registration.canonicalPath)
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
      "Ownership uses a bounded sample of recent chats and task references. Checkout contents were not scanned.",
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
