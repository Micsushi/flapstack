import type Database from "better-sqlite3"

export function repairWorkerReplies(
  db: Database.Database,
  subChatId: string,
  value: string,
  repairedIds?: string[],
) {
  if (!value.includes('"codex-runtime"')) return value
  const replies = db
    .prepare(
      `
    WITH workers AS (
      SELECT DISTINCT run_id, json_extract(payload_json, '$.agentId') AS thread_id
      FROM agent_activity_events
      WHERE sub_chat_id = ? AND kind = 'subagent' AND json_valid(payload_json)
        AND redaction_state = 'none' AND privacy_class IN ('public', 'sensitive')
        AND provider_thread_id <> json_extract(payload_json, '$.agentId')
        AND json_extract(payload_json, '$.label') IS NOT '/root'
    )
    SELECT run_id AS runId, json_extract(payload_json, '$.text') AS text,
           EXISTS(SELECT 1 FROM workers w WHERE w.run_id = a.run_id
             AND w.thread_id = a.provider_thread_id) AS worker
    FROM agent_activity_events a WHERE sub_chat_id = ? AND provider_thread_id IS NOT NULL
      AND kind = 'agent-text' AND phase = 'completed' AND redaction_state = 'none'
      AND privacy_class IN ('public', 'sensitive') AND json_valid(payload_json)
      AND EXISTS(SELECT 1 FROM workers w WHERE w.run_id = a.run_id)
  `,
    )
    .all(subChatId, subChatId) as Array<{ runId: string; text: string | null; worker: number }>
  if (!replies.some(({ worker }) => worker)) return value
  const byRun = new Map<string, { parent: Set<string>; child: Set<string> }>()
  for (const reply of replies) {
    if (!reply.text) continue
    const run = byRun.get(reply.runId) ?? { parent: new Set<string>(), child: new Set<string>() }
    const parts = reply.worker ? run.child : run.parent
    parts.add(reply.text.trim())
    byRun.set(reply.runId, run)
  }
  try {
    const messages = JSON.parse(value)
    if (!Array.isArray(messages)) return value
    let changed = false
    for (const message of messages) {
      const run = byRun.get(message?.metadata?.runId)
      if (message?.role !== "assistant" || !run?.child.size || !Array.isArray(message.parts))
        continue
      let repaired = false
      message.parts = message.parts.flatMap((part: { type?: string; text?: string }) => {
        const saved = part?.type === "text" ? part.text?.trim() : undefined
        if (!saved || run.parent.has(saved)) return [part]
        if (run.child.has(saved)) {
          repaired = true
          return []
        }
        const completions =
          saved.length >= 24 ? [...run.parent].filter((text) => text.startsWith(saved)) : []
        if (completions.length !== 1) return [part]
        repaired = true
        return [{ ...part, text: completions[0] }]
      })
      if (repaired) {
        changed = true
        if (typeof message.id === "string") repairedIds?.push(message.id)
      }
    }
    return changed ? JSON.stringify(messages) : value
  } catch {
    return value
  }
}
