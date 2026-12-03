import { app, safeStorage } from "electron"
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { inspectSafeStorageBackend } from "../safe-storage-backend"
import { secureCredentialFile } from "../credential-service"
import { randomUUID } from "node:crypto"

export const identitySchema = z
  .object({
    endpoint: z.string(),
    fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    label: z.string().min(1).max(120),
    deviceId: z.string().min(1).max(200),
    lastGrantId: z.string().min(1).max(200).optional(),
    privateKey: z.string().max(8192),
  })
  .strict()
export type RemoteIdentity = z.infer<typeof identitySchema>
// CredentialService's opaque IDs are explicitly MCP-only. Keep this signing
// identity separate from provider/MCP credential settings and their DTOs.
export class RemoteIdentityStore {
  private path() {
    return join(app.getPath("userData"), "remote-computer-identity.enc")
  }
  all(): RemoteIdentity[] {
    if (!existsSync(this.path())) return []
    if (!inspectSafeStorageBackend(safeStorage).available)
      throw new Error("Unlock protected storage to use your paired computers.")
    const saved: unknown = JSON.parse(safeStorage.decryptString(readFileSync(this.path())))
    if (Array.isArray(saved)) return z.array(identitySchema).parse(saved)
    return [identitySchema.parse(saved)]
  }
  load(): RemoteIdentity | null {
    return this.all()[0] ?? null
  }
  save(identity: RemoteIdentity): "encrypted" {
    if (!inspectSafeStorageBackend(safeStorage).available)
      throw new Error(
        "Protected storage is unavailable. Pairing was not saved; retry when OS credential storage is available.",
      )
    const current = identitySchema.parse(identity)
    const previous = this.all().filter((host) => host.fingerprint !== current.fingerprint)
    const plaintext = JSON.stringify([current, ...previous])
    const encrypted = safeStorage.encryptString(plaintext)
    if (safeStorage.decryptString(encrypted) !== plaintext)
      throw new Error("Protected identity verification failed.")
    const temporary = this.path() + `.${randomUUID()}.tmp`
    writeFileSync(temporary, encrypted, { mode: 0o600, flag: "wx" })
    secureCredentialFile(temporary)
    renameSync(temporary, this.path())
    return "encrypted"
  }
}
