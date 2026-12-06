import { useMemo, useState } from "react"
import type { RuntimeDefaultScope } from "../../../../shared/agent-runtime"
import { Button } from "../../ui/button"
import { trpc } from "../../../lib/trpc"
import {
  buildRuntimeSettingsRows,
  runtimePreferenceLabel,
} from "../../../features/agents/runtime-settings"

const SOURCE_LABELS = {
  project: "Project override",
  global: "Global default",
  product: "Built-in default",
}

function RuntimeQueryStatus({
  label,
  isLoading,
  isError,
  isFetching,
  onRetry,
}: {
  label: string
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  onRetry: () => void
}) {
  if (isLoading && !isError) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading {label}…
      </p>
    )
  }
  if (!isError) return null
  return (
    <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
      <span>Runtime {label} could not load. Existing values remain visible until it succeeds.</span>
      <button
        type="button"
        className="font-medium underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={isFetching}
        onClick={onRetry}
      >
        {isFetching ? "Retrying…" : "Retry"}
      </button>
    </div>
  )
}

export function AgentsRuntimesTab() {
  const utils = trpc.useUtils()
  const {
    data: projectsData,
    isLoading: projectsLoading,
    isError: projectsError,
    isFetching: projectsFetching,
    refetch: refetchProjects,
  } = trpc.projects.list.useQuery()
  const projects = projectsData ?? []
  const {
    data: defaultsData,
    isLoading: defaultsLoading,
    isError: defaultsError,
    isFetching: defaultsFetching,
    refetch: refetchDefaults,
  } = trpc.agentRuntimeDefaults.list.useQuery(undefined, {
    placeholderData: (previous) => previous,
  })
  const {
    data: releasesData,
    isLoading: releasesLoading,
    isError: releasesError,
    isFetching: releasesFetching,
    refetch: refetchReleases,
  } = trpc.agentRuntimeDefaults.capabilities.useQuery(undefined, {
    placeholderData: (previous) => previous,
  })
  const [projectId, setProjectId] = useState<string>("")
  const [announcement, setAnnouncement] = useState("")
  const defaults = defaultsData ?? []
  const releases = releasesData ?? []
  const settingsUnavailable =
    !defaultsData ||
    defaultsLoading ||
    defaultsError ||
    !releasesData ||
    releasesLoading ||
    releasesError ||
    (Boolean(projectId) && (projectsLoading || projectsError))
  const scope: RuntimeDefaultScope = projectId
    ? { type: "project", id: projectId }
    : { type: "global", id: null }
  const rows = useMemo(
    () => buildRuntimeSettingsRows({ scope, defaults, releases }),
    [defaults, releases, scope.type, projectId],
  )
  async function reloadAfterError(value: { message: string }) {
    setAnnouncement(value.message)
    try {
      const result = await refetchDefaults()
      setAnnouncement(
        `${value.message} ${result.isError ? "Current Runtime defaults could not reload. Retry below." : "Reloaded current Runtime defaults."}`,
      )
    } catch {
      setAnnouncement(`${value.message} Current Runtime defaults could not reload. Retry below.`)
    }
  }
  const write = trpc.agentRuntimeDefaults.write.useMutation({
    async onSuccess(value) {
      await utils.agentRuntimeDefaults.list.invalidate()
      setAnnouncement(`${value.harness} Runtime default saved.`)
    },
    onError: reloadAfterError,
  })
  const remove = trpc.agentRuntimeDefaults.delete.useMutation({
    async onSuccess() {
      await utils.agentRuntimeDefaults.list.invalidate()
      setAnnouncement("Project Runtime override reset.")
    },
    onError: reloadAfterError,
  })

  return (
    <section className="space-y-6 p-6" aria-labelledby="runtime-settings-heading">
      <div>
        <h1 id="runtime-settings-heading" className="text-lg font-semibold">
          Agent Runtimes
        </h1>
        <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="font-medium">Mode</dt>
          <dd>Default</dd>
          <dt className="font-medium">Codex</dt>
          <dd>Codex</dd>
          <dt className="font-medium">Claude</dt>
          <dd>Claude Code</dd>
          <dt className="font-medium">Gemini</dt>
          <dd>Antigravity</dd>
          <dt className="font-medium">Other providers</dt>
          <dd>Flapstack Native</dd>
        </dl>
      </div>

      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">Archived runtime settings</summary>
        <div className="mt-3 space-y-4">
          <p className="text-sm text-muted-foreground">
            These overrides remain available for diagnostics and rollback on chats and workflows
            that use Automatic runtime selection.
          </p>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Scope</span>
            <select
              data-settings-id="runtime-settings-table"
              aria-label="Runtime settings scope"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              className="block h-9 w-full rounded-md border border-input bg-background px-3"
            >
              <option value="">Global defaults</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  Project: {project.name}
                </option>
              ))}
            </select>
          </label>

          <RuntimeQueryStatus
            label="project scope"
            isLoading={projectsLoading}
            isError={projectsError}
            isFetching={projectsFetching}
            onRetry={() => void refetchProjects()}
          />
          <RuntimeQueryStatus
            label="defaults"
            isLoading={defaultsLoading}
            isError={defaultsError}
            isFetching={defaultsFetching}
            onRetry={() => void refetchDefaults()}
          />
          <RuntimeQueryStatus
            label="capabilities"
            isLoading={releasesLoading}
            isError={releasesError}
            isFetching={releasesFetching}
            onRetry={() => void refetchReleases()}
          />
          {defaultsData ? (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <caption className="sr-only">Runtime defaults by agent harness</caption>
                <thead className="bg-muted/40 text-left">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Harness
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Runtime
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Effective default
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const effective = row.options.find(
                      (option) => option.value === row.effective.preference,
                    )
                    return (
                      <tr key={row.harness} className="border-t align-top">
                        <th scope="row" className="px-3 py-3 text-left font-medium">
                          {row.label}
                        </th>
                        <td className="px-3 py-3">
                          <select
                            aria-label={`${row.label} Runtime`}
                            value={row.selected}
                            disabled={settingsUnavailable || write.isPending || remove.isPending}
                            onChange={(event) => {
                              const preference = event.target.value as typeof row.selected
                              write.mutate({
                                scope,
                                harness: row.harness,
                                preference,
                                expectedVersion: row.version,
                              })
                            }}
                            className="h-8 rounded-md border border-input bg-background px-2"
                          >
                            {row.options.map((option) => (
                              <option
                                key={option.value}
                                value={option.value}
                                disabled={
                                  !option.compatible ||
                                  (!option.available && option.value !== row.selected)
                                }
                              >
                                {option.label}
                                {!option.compatible
                                  ? " — incompatible"
                                  : !option.available
                                    ? " — unavailable"
                                    : ""}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="max-w-xs px-3 py-3 text-xs text-muted-foreground">
                          <span className="block font-medium text-foreground">
                            {runtimePreferenceLabel(row.effective.preference)}
                          </span>
                          <span className="block">{SOURCE_LABELS[row.effective.source]}</span>
                          {effective?.reason ? (
                            <span className="mt-1 block">{effective.reason}</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-3">
                          {projectId && row.version > 0 ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Reset ${row.label} project override`}
                              disabled={settingsUnavailable || write.isPending || remove.isPending}
                              onClick={() =>
                                remove.mutate({
                                  scope,
                                  harness: row.harness,
                                  expectedVersion: row.version,
                                })
                              }
                            >
                              Reset
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </details>

      <div data-settings-id="runtime-diagnostics" tabIndex={-1} className="rounded-lg border p-4">
        <h2 className="font-medium">Launch diagnostics</h2>
        {releasesData ? (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {releases.map((release) => (
              <li key={release.runtime}>
                {runtimePreferenceLabel(release.runtime)}:{" "}
                {release.enabledForNewLaunches ? "available" : release.reason}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  )
}
