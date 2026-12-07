export type InventoryRow = {
  id: string
  target: string
  owner: string
  status: "Active" | "Review" | "Unverified"
  evidence: string
  observedAt: number
  changedAt?: number
  bytes?: number
}

export type InventoryGroup = {
  name: string
  consequence: string
  rows: InventoryRow[]
  limitation?: string
}

export type WorkspaceInventory = {
  projectId: string
  observedAt: number
  groups: InventoryGroup[]
}
