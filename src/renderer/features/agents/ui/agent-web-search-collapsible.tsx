"use client"

import { memo, useState, useMemo } from "react"
import { ChevronRight, Globe } from "lucide-react"

import { areToolPropsEqual } from "./agent-tool-utils"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { cn } from "../../../lib/utils"
import { getToolStatus } from "./agent-tool-registry"

interface SearchResult {
  title: string
  url: string
}

interface AgentWebSearchCollapsibleProps {
  part: any
  chatStatus?: string
}

export const AgentWebSearchCollapsible = memo(function AgentWebSearchCollapsible({
  part,
  chatStatus,
}: AgentWebSearchCollapsibleProps) {
  const [isExpanded, setIsExpanded] = useState(false)

  const { isPending, isError, isInterrupted } = getToolStatus(part, chatStatus)

  const inputQueries: unknown = part.input?.queries
  const queries = Array.isArray(inputQueries)
    ? inputQueries.filter((value): value is string => typeof value === "string" && !!value.trim())
    : []
  const query = queries[0] ?? (typeof part.input?.query === "string" ? part.input.query : "")

  const results = useMemo(() => {
    if (!part.output?.results) return []

    const rawResults = part.output.results
    const allResults: SearchResult[] = []

    for (const result of rawResults) {
      if (result.content && Array.isArray(result.content)) {
        for (const item of result.content) {
          if (item.title && item.url) {
            allResults.push({ title: item.title, url: item.url })
          }
        }
      } else if (result.title && result.url) {
        allResults.push({ title: result.title, url: result.url })
      }
    }

    return allResults
  }, [part.output?.results])

  const hasDetails = queries.length > 1 || results.length > 0
  const summary = (
    <>
      <Globe aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="shrink-0">
        {isPending ? (
          <TextShimmer as="span" duration={1.2} className="text-xs">
            Searching the web
          </TextShimmer>
        ) : isError ? (
          "Web search failed"
        ) : isInterrupted ? (
          "Web search interrupted"
        ) : (
          "Searched the web"
        )}
      </span>
      {query && <span className="min-w-0 truncate">{query}</span>}
      {queries.length > 1 && <span className="shrink-0">+{queries.length - 1}</span>}
    </>
  )
  const rowClass =
    "flex min-h-7 w-full items-center gap-2 px-2 py-1 text-left text-xs text-muted-foreground"

  return (
    <div>
      {hasDetails && !isPending ? (
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded(!isExpanded)}
          className={cn(
            rowClass,
            "rounded-md hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          {summary}
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3.5 shrink-0", isExpanded && "rotate-90")}
          />
        </button>
      ) : (
        <div className={rowClass}>{summary}</div>
      )}

      {isExpanded && hasDetails && (
        <div className="px-2 pb-1">
          {queries.length > 1 && (
            <ul
              aria-label="Search queries"
              className="space-y-1 px-2 py-1 text-xs text-muted-foreground"
            >
              {queries.map((text, index) => (
                <li key={index} className="break-words">
                  {text}
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-1">
            {results.map((result, idx) => (
              <a
                key={idx}
                href={result.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block px-2 py-0.5 text-xs text-foreground truncate rounded hover:bg-muted/50 transition-colors"
              >
                {result.title}
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}, areToolPropsEqual)
