import { configDefaults, defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"

import { prepareProjectRecordsSource } from "./scripts/lib/project-records-source.mjs"
const recordsSource = prepareProjectRecordsSource(fileURLToPath(new URL(".", import.meta.url)))

const boundedHost = ["win32", "darwin"].includes(process.platform)

export default defineConfig({
  resolve: {
    alias: {
      "@project-records": recordsSource,
      "@": fileURLToPath(new URL("./src/renderer", import.meta.url)),
    },
  },
  plugins: [
    {
      name: "strip-node-shebang-on-windows",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith(".mjs") && code.startsWith("#!")) {
          return code.replace(/^#!.*\r?\n/, "")
        }
      },
    },
  ],
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    exclude: [...configDefaults.exclude, "tests/quarantine/**"],
    setupFiles: ["tests/setup-beta-features.ts"],
    passWithNoTests: false,
    // Why: Native integration tests contend heavily at Vitest's host-wide default on Windows and macOS.
    maxWorkers: boundedHost ? 4 : undefined,
    testTimeout: boundedHost ? 20_000 : 5_000,
  },
})
