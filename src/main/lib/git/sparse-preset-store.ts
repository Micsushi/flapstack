import { createHash } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { getDatabase, sparseCheckoutPresets } from "../db"
import { sparseCheckoutPresetSchema, validateSparseCheckoutPreset } from "./sparse-checkout"

export const sparsePresetIdSchema = z.string().uuid()
const maxPresets = 24
const savedPresetSchema = sparseCheckoutPresetSchema.extend({ id: sparsePresetIdSchema })
type Preset = z.infer<typeof sparseCheckoutPresetSchema>
type SavedPreset = z.infer<typeof savedPresetSchema>
type Scope = { projectId: string; scope: string }
type PresetReader = Pick<ReturnType<typeof getDatabase>, "select">

export class SparsePresetStoreError extends Error {}

export function sparsePresetScope(identity: string[]) {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex")
}

export function readSparsePresets(
  { projectId, scope }: Scope,
  db: PresetReader = getDatabase(),
): SavedPreset[] {
  const rows = db
    .select({
      id: sparseCheckoutPresets.id,
      name: sparseCheckoutPresets.name,
      mode: sparseCheckoutPresets.mode,
      rules: sparseCheckoutPresets.rules,
    })
    .from(sparseCheckoutPresets)
    .where(
      and(eq(sparseCheckoutPresets.projectId, projectId), eq(sparseCheckoutPresets.scope, scope)),
    )
    .orderBy(sparseCheckoutPresets.name, sparseCheckoutPresets.id)
    .limit(maxPresets + 1)
    .all()
  try {
    if (rows.length > maxPresets) throw new Error()
    return rows.map((row) => {
      const preset = savedPresetSchema.parse({ ...row, rules: JSON.parse(row.rules) })
      validateSparseCheckoutPreset(preset)
      return preset
    })
  } catch {
    throw new SparsePresetStoreError("Could not read saved presets for this worktree.")
  }
}

export function sameSparsePreset(prior: Preset | null, expected: Preset | null) {
  return prior && expected
    ? prior.name === expected.name &&
        prior.mode === expected.mode &&
        prior.rules.length === expected.rules.length &&
        prior.rules.every((rule, index) => rule === expected.rules[index])
    : prior === expected
}

export function changeSparsePreset(
  target: Scope,
  id: string,
  expected: Preset | null,
  replacement: Preset | null,
): { prior: Preset | null; current: Preset | null } {
  return getDatabase().transaction(
    (tx) => {
      const presets = readSparsePresets(target, tx)
      const existing = presets.find((preset) => preset.id === id)
      const prior = existing
        ? { name: existing.name, mode: existing.mode, rules: existing.rules }
        : null
      if (!sameSparsePreset(prior, expected)) {
        throw new SparsePresetStoreError("This saved preset changed. Reload it and try again.")
      }

      const current = replacement
        ? { name: replacement.name.trim(), mode: replacement.mode, rules: replacement.rules }
        : null
      if (current) {
        validateSparseCheckoutPreset(current)
        if (!existing && presets.length >= maxPresets) {
          throw new SparsePresetStoreError("This worktree has reached its saved preset limit.")
        }
        if (
          presets.some(
            (preset) =>
              preset.id !== id && preset.name.toLowerCase() === current.name.toLowerCase(),
          )
        ) {
          throw new SparsePresetStoreError("This worktree already has a preset with that name.")
        }
        const values = {
          name: current.name,
          mode: current.mode,
          rules: JSON.stringify(current.rules),
        }
        tx.insert(sparseCheckoutPresets)
          .values({ ...target, id, ...values })
          .onConflictDoUpdate({
            target: [
              sparseCheckoutPresets.projectId,
              sparseCheckoutPresets.scope,
              sparseCheckoutPresets.id,
            ],
            set: values,
          })
          .run()
      } else if (existing) {
        tx.delete(sparseCheckoutPresets)
          .where(
            and(
              eq(sparseCheckoutPresets.projectId, target.projectId),
              eq(sparseCheckoutPresets.scope, target.scope),
              eq(sparseCheckoutPresets.id, id),
            ),
          )
          .run()
      }
      return { prior, current }
    },
    { behavior: "immediate" },
  )
}
