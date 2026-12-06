export interface DiscordAlert {
  title: string
  body: string
  color?: number
}

export interface DiscordSendResult {
  ok: boolean
  status?: number
  error?: string
}

const DEFAULT_TIMEOUT_MS = 10_000

export async function sendDiscordAlert(
  webhookUrl: string,
  alert: DiscordAlert,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<DiscordSendResult> {
  if (
    !webhookUrl ||
    !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(webhookUrl)
  ) {
    return { ok: false, error: "Invalid Discord webhook URL" }
  }
  const payload = {
    embeds: [
      {
        title: alert.title.slice(0, 256),
        description: alert.body.slice(0, 4096),
        color: alert.color ?? 0x5865f2,
        timestamp: new Date().toISOString(),
      },
    ],
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (!res.ok) {
      return { ok: false, status: res.status, error: `Discord webhook returned ${res.status}` }
    }
    return { ok: true, status: res.status }
  } catch (err) {
    const raw = String((err as Error)?.message ?? err)
    const sanitized = raw.split(webhookUrl).join("[webhook]")
    return { ok: false, error: sanitized }
  } finally {
    clearTimeout(timer)
  }
}
