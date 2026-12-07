import { createHash } from "node:crypto"
import type Database from "better-sqlite3"
import type { AgentActivityAppend } from "../../../../shared/agent-activity"
import type { RuntimeAdapterContext } from "../../../../shared/agent-runtime"
import { CODEX_THREAD_NAME_RECEIPT_EVENT } from "../../../../shared/codex-thread-visibility"

function nameDigest(name: string): number[] {
  const bytes = createHash("sha256").update(name).digest()
  // Why: Private activity strips text fields, so the digest must use numeric words.
  return Array.from({ length: 8 }, (_, index) => bytes.readUInt32BE(index * 4))
}

function truncateName(name: string, length: number): string {
  return name.slice(0, length).replace(/[\uD800-\uDBFF]$/, "")
}

export function codexThreadNameReceipt(threadId: string, name: string): AgentActivityAppend {
  return {
    provider: "flapstack",
    providerThreadId: threadId,
    kind: "private-metadata",
    phase: "snapshot",
    displayClass: "private",
    privacyClass: "private",
    payload: {
      eventType: CODEX_THREAD_NAME_RECEIPT_EVENT,
      metadata: { nameDigest: nameDigest(name) },
    },
  }
}

export function resolveCodexThreadName(
  db: Database.Database,
  context: Pick<RuntimeAdapterContext, "chatId" | "subChatId">,
  threadId: string,
  existingName?: string | null,
): string | null {
  const row = db
    .prepare(
      `SELECT p.name AS project, COALESCE(NULLIF(TRIM(s.name), 'New Chat'), NULLIF(TRIM(c.name), 'New Chat')) AS title
       FROM chats c LEFT JOIN sub_chats s ON s.chat_id=c.id AND s.id=?
       LEFT JOIN projects p ON p.id=c.project_id WHERE c.id=? AND (? IS NULL OR s.id IS NOT NULL)`,
    )
    .get(context.subChatId, context.chatId, context.subChatId) as
    { project: string | null; title: string | null } | undefined
  if (!row) return null

  const project = row.project?.trim() || "Flapstack"
  const fallback = `Chat ${(context.subChatId ?? context.chatId).slice(0, 8)}`
  const legacyPlaceholder = `${row.project || "Flapstack"} / ${fallback}`.slice(0, 160)
  if (existingName) {
    const prior = db
      .prepare(
        `SELECT json_extract(payload_json, '$.metadata.nameDigest') AS digest
         FROM agent_activity_events
         WHERE chat_id=? AND sub_chat_id IS ? AND provider_thread_id=? AND provider='flapstack'
           AND runtime='codex' AND kind='private-metadata' AND phase='snapshot'
           AND json_valid(payload_json) AND json_extract(payload_json, '$.eventType')=?
         ORDER BY storage_id DESC LIMIT 1`,
      )
      .get(context.chatId, context.subChatId, threadId, CODEX_THREAD_NAME_RECEIPT_EVENT) as
      { digest: string | null } | undefined
    if (
      prior
        ? prior.digest !== JSON.stringify(nameDigest(existingName))
        : existingName !== legacyPlaceholder
    )
      return null
  }

  const prefix = `${truncateName(project, 60)} / `
  return prefix + truncateName(row.title || fallback, 160 - prefix.length)
}
