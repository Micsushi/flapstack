import {
  UsageNotImplementedError,
  type UsageProviderContext,
  type UsageSampleInput,
} from "../../types"
import type { CursorSourceResult } from "./source-internal"

export function probeCliSource(): CursorSourceResult {
  return {
    available: false,
    status: "source-unavailable",
    detail:
      "cursor-agent CLI usage output is a reserved last-resort slot; unimplemented this stage.",
    samples: [],
  }
}

export async function pollCliSource(_ctx: UsageProviderContext): Promise<UsageSampleInput[]> {
  throw new UsageNotImplementedError("cursor", "source-cli.poll")
}
