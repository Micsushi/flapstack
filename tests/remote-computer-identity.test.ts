import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { RemoteIdentityStore } from "../src/main/lib/mobile-client/identity"
import { RemoteComputerClient } from "../src/main/lib/mobile-client/service"

const fixture = vi.hoisted(() => ({ directory: "" }))
vi.mock("electron", () => ({
  app: { getPath: () => fixture.directory },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (value: Buffer) => value.toString(),
  },
}))
vi.mock("../src/main/lib/credential-service", () => ({ secureCredentialFile: () => {} }))

beforeEach(() => {
  fixture.directory = mkdtempSync(join(tmpdir(), "flapstack-hosts-"))
})
afterEach(() => {
  rmSync(fixture.directory, { recursive: true, force: true })
})

it("keeps the original host when pairing another and restores the selected host on restart", () => {
  const file = join(fixture.directory, "remote-computer-identity.enc")
  const first = {
    label: "SD",
    deviceId: "sd",
    endpoint: "https://192.168.1.2:4000",
    fingerprint: "sha256:" + "a".repeat(64),
    privateKey: "test-key",
  }
  const second = {
    ...first,
    label: "SG",
    deviceId: "sg",
    endpoint: "https://192.168.1.3:4000",
    fingerprint: "sha256:" + "b".repeat(64),
  }
  writeFileSync(file, JSON.stringify(first))
  const store = new RemoteIdentityStore()
  expect(store.load()).toEqual(first)
  store.save(second)
  const client = new RemoteComputerClient(store)
  expect(client.hosts().map((host) => host.label)).toEqual(["SG", "SD"])
  expect(client.hosts()[0]).not.toHaveProperty("privateKey")
  expect(client.selectHost(first.fingerprint).host?.label).toBe("SD")
  expect(new RemoteIdentityStore().all()).toEqual([first, second])
  writeFileSync(file, "invalid")
  expect(() => store.save(first)).toThrow()
  expect(readFileSync(file, "utf8")).toBe("invalid")
})
