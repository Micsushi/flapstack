import { cn } from "../../../../lib/utils"
import { LuCircleDot, LuGitMerge, LuGitPullRequest } from "react-icons/lu"

export type PRState = "open" | "merged" | "closed" | "draft"

interface PRIconProps {
  state: PRState
  className?: string
}

const stateStyles: Record<PRState, string> = {
  open: "text-emerald-500",
  merged: "text-violet-500",
  closed: "text-red-500",
  draft: "text-muted-foreground",
}

export function PRIcon({ state, className }: PRIconProps) {
  const baseClass = cn(stateStyles[state], className)

  if (state === "merged") {
    return <LuGitMerge className={baseClass} />
  }

  if (state === "closed") {
    return <LuCircleDot className={baseClass} />
  }

  return <LuGitPullRequest className={baseClass} />
}
