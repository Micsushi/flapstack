import {
  UsageNotImplementedError,
  type UsageProviderContext,
  type UsageSampleInput,
} from "../../types"
import type { CursorSourceResult } from "./source-internal"

export function probeAdminSource(): CursorSourceResult {
  return {
    available: false,
    status: "source-unavailable",
    detail:
      "Cursor Admin API (team/admin only) is a reserved fallback slot; unimplemented this stage.",
    samples: [],
  }
}

export async function pollAdminSource(_ctx: UsageProviderContext): Promise<UsageSampleInput[]> {
  throw new UsageNotImplementedError("cursor", "source-admin.poll")
}
