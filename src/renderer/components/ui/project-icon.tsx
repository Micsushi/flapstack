import { useState } from "react"
import { FolderOpen } from "lucide-react"
import { useProjectIcon } from "../../lib/hooks/use-project-icon"
import { cn } from "../../lib/utils"

interface ProjectIconProps {
  project:
    | {
        id: string
        iconPath?: string | null
        updatedAt?: string | Date | null
        gitOwner?: string | null
        gitProvider?: string | null
      }
    | null
    | undefined
  className?: string
}

export function ProjectIcon({ project, className }: ProjectIconProps) {
  const { src, hasError } = useProjectIcon(project)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  if (!project || hasError || !src || failedSrc === src) {
    return <FolderOpen className={cn("text-muted-foreground flex-shrink-0", className)} />
  }

  return (
    <img
      src={src}
      alt=""
      className={cn("rounded-sm flex-shrink-0 object-cover", className)}
      onError={() => setFailedSrc(src)}
    />
  )
}
