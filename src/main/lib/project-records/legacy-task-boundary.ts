import { projectRecordsEnabled } from "./mode"
export function assertLegacyTaskTransitionAllowed(env = process.env): void {
  if (projectRecordsEnabled(env)) {
    throw new Error(
      "Project records owns task transitions. Use the shared board workflow action with its current revision and claim.",
    )
  }
}
