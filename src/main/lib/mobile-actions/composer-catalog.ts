import {
  CLAUDE_MODELS,
  CURSOR_MODELS,
  DEFAULT_CURSOR_MODEL_ID,
  selectableCodexModels,
} from "../../../shared/model-catalog"
import {
  remoteComposerCatalogSchema,
  type RemoteComposerCatalog,
} from "../../../shared/mobile-control"
import { requireRuntimeLaunchAuthority } from "../agent-runtime/launch-access"
import { antigravityModels, resolveAntigravityBinary } from "../agent-runtime/antigravity/adapter"
import { resolveCursorAgentBinary } from "../cursor/binary"
import { listCursorModels } from "../cursor/integration"
import { probeLocalModelCatalog } from "../harness/local-model-catalog"
import { getProviderKeyAsync } from "../harness/opencode-sidecar/credentials"
import { getAvailableProviderModels } from "../harness/opencode-sidecar/models"
import { getUsageSecret } from "../usage/secrets"

export async function readRemoteComposerCatalog(
  databasePath: string,
): Promise<RemoteComposerCatalog> {
  type Group = RemoteComposerCatalog[number]
  const authority = requireRuntimeLaunchAuthority(databasePath)
  const checks: Promise<Group | null>[] = [
    authority.probe("codex", "codex").then((probe) =>
      probe.available
        ? {
            harness: "codex",
            models: selectableCodexModels(probe.codexModels, "chatgpt").map(
              ({ id, name, reasoningLevels }) => ({ id, name, efforts: [...reasoningLevels] }),
            ),
          }
        : null,
    ),
    authority.probe("claude-code", "claude-code").then((probe) =>
      probe.available
        ? {
            harness: "claude-code",
            models: CLAUDE_MODELS.map((model) => ({
              id: model.id,
              name: `${model.name} ${model.version}`,
              efforts: "efforts" in model ? [...model.efforts] : [],
            })),
          }
        : null,
    ),
    Promise.resolve().then(async () => {
      if (!resolveAntigravityBinary()) return null
      return {
        harness: "antigravity",
        models: (await antigravityModels()).map(({ id, name, nativeEfforts }) => ({
          id,
          name,
          efforts: nativeEfforts?.map(({ value }) => value) ?? [],
        })),
      }
    }),
    Promise.resolve().then(async () => {
      if (!resolveCursorAgentBinary()) return null
      const ids = await listCursorModels(getUsageSecret("cursor.api_key"))
      return {
        harness: "cursor-agent",
        models: (ids.length ? ids : [DEFAULT_CURSOR_MODEL_ID]).map((id) => ({
          id,
          name: CURSOR_MODELS.find((entry) => entry.id === id)?.name ?? id,
          efforts: [],
        })),
      }
    }),
    ...(["openrouter", "nanogpt"] as const).map(async (harness): Promise<Group | null> => {
      if (!(await getProviderKeyAsync(harness))) return null
      return {
        harness,
        models: getAvailableProviderModels(harness).models.map(({ id, label }) => ({
          id,
          name: label,
          efforts: [],
        })),
      }
    }),
    probeLocalModelCatalog().then((catalog) =>
      catalog.state === "ready"
        ? {
            harness: "local",
            models: catalog.models
              .filter(
                ({ capabilities }) =>
                  capabilities.chat.state === "supported" &&
                  capabilities.streaming.state === "supported",
              )
              .map(({ identity }) => ({
                id: identity.modelId,
                name: identity.modelId,
                efforts: [],
              })),
          }
        : null,
    ),
  ]
  const results = await Promise.allSettled(checks)
  return remoteComposerCatalogSchema.parse(
    results.flatMap((entry) =>
      entry.status === "fulfilled" && entry.value?.models.length
        ? [{ ...entry.value, models: entry.value.models.slice(0, 100) }]
        : [],
    ),
  )
}
