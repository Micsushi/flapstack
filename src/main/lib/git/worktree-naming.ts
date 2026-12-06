import { existsSync } from "node:fs"
import { join } from "node:path"
import { adjectives, uniqueNamesGenerator } from "unique-names-generator"
import { landscapes } from "./dictionaries/landscapes"

const MAX_RETRIES = 10

function generateLandscapeName(): string {
  return uniqueNamesGenerator({
    dictionaries: [adjectives, landscapes],
    separator: "-",
    length: 2,
    style: "lowerCase",
  })
}

export function sanitizeProjectName(name: string): string {
  const sanitized = name
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9\-.]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)

  return sanitized || "project"
}

export function sanitizeWorktreeName(name: string): string {
  const sanitized = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 50)
    .replace(/[.-]+$/g, "")

  if (!sanitized) throw new Error("Enter a worktree name using letters or numbers.")
  return sanitized
}

export function resolveWorktreeFolderName(parentDir: string, requestedName?: string): string {
  if (!requestedName?.trim()) return generateWorktreeFolderName(parentDir)

  const folderName = sanitizeWorktreeName(requestedName)
  if (existsSync(join(parentDir, folderName))) {
    throw new Error(`A folder named "${folderName}" already exists in this location.`)
  }
  return folderName
}

export function generateWorktreeFolderName(parentDir: string): string {
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const name = generateLandscapeName()
    if (!existsSync(join(parentDir, name))) {
      return name
    }
  }

  const baseName = generateLandscapeName()

  for (let suffix = 2; suffix <= 999; suffix++) {
    const name = `${baseName}-${suffix}`
    if (!existsSync(join(parentDir, name))) {
      return name
    }
  }

  return `${baseName}-${Date.now().toString(36)}`
}
