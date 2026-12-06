import { createHash } from "node:crypto"

export function credentialAccountTag(kind: "openai" | "anthropic", credential: string): string {
  const fingerprint = createHash("sha256").update(credential).digest("hex").slice(0, 16)
  return `${kind}-admin-${fingerprint}`
}
