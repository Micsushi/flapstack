export interface ParsedDiffFile {
  key: string
  oldPath: string
  newPath: string
  additions: number
  deletions: number
  isNewFile?: boolean
  isDeletedFile?: boolean
}
