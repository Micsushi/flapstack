import { defineConfig, externalizeDepsPlugin } from "electron-vite"
import { isAbsolute, relative, resolve, sep } from "node:path"
import react from "@vitejs/plugin-react"
import tailwindcss from "tailwindcss"
import autoprefixer from "autoprefixer"
import { prepareProjectRecordsSource } from "./scripts/lib/project-records-source.mjs"

const isDev = process.env.NODE_ENV !== "production"
const mainSource = resolve(__dirname, "src/main")
const recordsSource = prepareProjectRecordsSource(__dirname)

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ["superjson", "trpc-electron", "gray-matter", "async-mutex"],
      }),
    ],
    build: {
      lib: {
        entry: {
          index: resolve(__dirname, "src/main/index.ts"),
          "kokoro-synthesis": resolve(__dirname, "src/main/kokoro-synthesis.ts"),
          "mcp-control-stdio": resolve(__dirname, "src/main/mcp-control-stdio.ts"),
          "usage-daemon": resolve(__dirname, "src/main/usage-daemon.ts"),
        },
      },
      rollupOptions: {
        external: [
          "electron",
          "better-sqlite3",
          "@prisma/client",
          // Why: The Claude SDK is ESM-only and is loaded through dynamic import from the main bundle.
          "@anthropic-ai/claude-agent-sdk",
        ],
        output: {
          format: "cjs",
        },
      },
    },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ["trpc-electron"],
      }),
    ],
    build: {
      lib: {
        entry: resolve(__dirname, "src/preload/index.ts"),
      },
      rollupOptions: {
        external: ["electron"],
        output: {
          format: "cjs",
        },
      },
    },
  },
  renderer: {
    server: {
      port: Number(process.env.FLAPSTACK_DEV_PORT ?? 5173),
      strictPort: true,
    },
    plugins: [
      {
        name: "renderer-process-boundary",
        enforce: "pre",
        load(id) {
          const [filename] = id.split("?", 1)
          if (!isAbsolute(filename)) return null
          const file = relative(mainSource, filename)
          if (file !== ".." && !file.startsWith(".." + sep) && !isAbsolute(file)) {
            this.error(
              `Renderer cannot load src/main/${file}. Move shared logic to src/shared or call the main process through preload.`,
            )
          }
          return null
        },
      },
      react({
        jsxImportSource: isDev ? "@welldone-software/why-did-you-render" : undefined,
      }),
    ],
    resolve: {
      alias: {
        "@": resolve(__dirname, "src/renderer"),
        "@project-records": recordsSource,
      },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
          login: resolve(__dirname, "src/renderer/login.html"),
        },
      },
    },
    css: {
      postcss: {
        plugins: [tailwindcss, autoprefixer],
      },
    },
  },
})
