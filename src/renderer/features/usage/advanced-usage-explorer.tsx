import { useEffect, useReducer, useRef, useState, type FormEvent } from "react"
import type {
  UsageBudgetAction,
  UsageBudgetReset,
  UsageBudgetScope,
  UsageRollupQuality,
  UsageRollupScope,
} from "../../../shared/advanced-usage"
import {
  ONWATCH_UNASSIGNED_ACCOUNT,
  usageBudgetCreateSchema,
  usageRollupQuerySchema,
} from "../../../shared/advanced-usage"
import type { UsageExplorerMetric } from "../../../shared/advanced-usage-explorer"
import { trpc } from "../../lib/trpc"
import {
  ADVANCED_USAGE_A11Y,
  advancedUsageExplorerReducer,
  formatExplorerMetric,
  initialAdvancedUsageExplorerState,
  insightCopy,
  qualityCopy,
  splitUsageFilter,
} from "./advanced-usage-model"

const QUALITY_VALUES = ["exact", "provider-reported", "estimated", "unknown"] as const
const SOURCE_CLASS_VALUES = [
  "provider-account-total",
  "flapstack-run",
  "external-provider",
  "unknown",
] as const

type FilterDraft = {
  scopeType: UsageRollupScope["type"]
  scopeId: string
  scopeProviderId: string
  scopeAccountTag: string
  providerIds: string
  accountTags: string
  harnesses: string
  models: string
  sources: string
  qualities: UsageRollupQuality[]
  sourceClasses: (typeof SOURCE_CLASS_VALUES)[number][]
  from: string
  to: string
}

type BudgetDraft = {
  id: string | null
  expectedVersion: number | null
  name: string
  enabled: boolean
  scopeType: UsageBudgetScope["type"]
  scopeId: string
  providerId: string
  accountTag: string
  thresholdType: "cost-usd-micros" | "total-tokens" | "request-count" | "quota-percent-micros"
  thresholdValue: string
  action: UsageBudgetAction
  resetType: UsageBudgetReset["type"]
  timezone: string
}

export function AdvancedUsageExplorer() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const [state, dispatch] = useReducer(advancedUsageExplorerReducer, undefined, () =>
    initialAdvancedUsageExplorerState(Date.now(), timezone),
  )
  const [filters, setFilters] = useState<FilterDraft>(() => filterDraft(state.query))
  const [savedViewName, setSavedViewName] = useState("")
  const [includeRedactedRawPayload, setIncludeRedactedRawPayload] = useState(false)
  const [budget, setBudget] = useState<BudgetDraft>(() => emptyBudget(timezone))
  const budgetSubmission = useRef<BudgetDraft | null>(null)
  const [budgetValidation, setBudgetValidation] = useState<string | null>(null)
  const utils = trpc.useUtils()
  function refreshViews() {
    void utils.usage.listExplorerViews
      .invalidate()
      .catch(() => console.warn("Could not refresh the saved views"))
  }
  function refreshBudgets() {
    void utils.usage.listBudgets.invalidate().catch(() => console.warn("Could not refresh budgets"))
  }

  const explorer = trpc.usage.queryExplorer.useQuery(state.query)
  const insight = trpc.usage.queryInsights.useQuery({
    rollup: { ...state.query, bucket: "none", groupBy: "none", cursor: null, limit: 500 },
    metric: state.metric,
  })
  const views = trpc.usage.listExplorerViews.useQuery()
  const budgets = trpc.usage.listBudgets.useQuery({ enabledOnly: false })
  const saveView = trpc.usage.saveExplorerView.useMutation({
    onSuccess: (view) => {
      dispatch({ type: "saved", view })
      setSavedViewName(view.name)
      refreshViews()
    },
  })
  const deleteView = trpc.usage.deleteExplorerView.useMutation({
    onSuccess: () => {
      dispatch({ type: "deleted-view" })
      setSavedViewName("")
      refreshViews()
    },
  })
  const createBudget = trpc.usage.createBudget.useMutation({
    onSuccess: (result) => budgetSaved("Budget created.", result),
    onSettled: () => {
      budgetSubmission.current = null
    },
  })
  const updateBudget = trpc.usage.updateBudget.useMutation({
    onSuccess: (result) => budgetSaved("Budget updated.", result),
    onSettled: () => {
      budgetSubmission.current = null
    },
  })
  const deleteBudget = trpc.usage.deleteBudget.useMutation({
    onSuccess: (_result, input) => {
      setBudget((current) =>
        current.id === input.id ? { ...current, id: null, expectedVersion: null } : current,
      )
      dispatch({
        type: "message",
        message: "Budget deleted. Any open draft is retained as an unsaved copy.",
      })
      refreshBudgets()
    },
  })
  const exportUsage = trpc.usage.exportAdvancedUsage.useMutation({
    onSuccess: (result) => {
      downloadText(result.filename, result.mimeType, result.content)
      dispatch({
        type: "message",
        message: `Exported ${result.factCount} filtered facts; raw payload ${result.rawPayloadPolicy}.`,
      })
    },
  })

  const result = explorer.data
  const rollup = result?.rollup
  const selectedAggregate =
    state.selectedAggregateKey === "totals"
      ? rollup?.totals
      : rollup?.items.find((item) => item.key === state.selectedAggregateKey)
  const selectedFactIds = new Set(selectedAggregate?.factIds ?? [])
  const selectedFacts = (result?.facts ?? []).filter((fact) => selectedFactIds.has(fact.id))
  const chartMax = Math.max(
    1,
    ...(rollup?.items.map((item) => metricValue(item.metrics, state.metric) ?? 0) ?? []),
  )
  const selectedQuality = selectedAggregate?.quality ?? "unknown"
  const selectedQualityCopy = qualityCopy(selectedQuality)

  function budgetSaved(message: string, result: { id: string; version: number }) {
    const submitted = budgetSubmission.current
    setBudget((current) =>
      current === submitted
        ? emptyBudget(timezone)
        : submitted && current.id === submitted.id
          ? { ...current, id: result.id, expectedVersion: result.version }
          : current,
    )
    dispatch({ type: "message", message: `${message} Only the submitted values were saved.` })
    refreshBudgets()
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    const scope = rollupScope(filters)
    const parsed = usageRollupQuerySchema.parse({
      ...state.query,
      scope,
      providerIds: splitUsageFilter(filters.providerIds),
      accountTags: splitUsageFilter(filters.accountTags),
      harnesses: splitUsageFilter(filters.harnesses),
      models: splitUsageFilter(filters.models),
      sources: splitUsageFilter(filters.sources),
      qualities: filters.qualities.length ? filters.qualities : undefined,
      sourceClasses: filters.sourceClasses.length ? filters.sourceClasses : undefined,
      fromMs: filters.from ? new Date(filters.from).getTime() : undefined,
      toMs: filters.to ? new Date(filters.to).getTime() : undefined,
      cursor: null,
    })
    dispatch({ type: "query", query: parsed })
  }

  function setTimePreset(days: number | null) {
    const toMs = Date.now()
    const next = {
      ...filters,
      from: days === null ? "" : localDateTime(toMs - days * 24 * 60 * 60 * 1_000),
      to: days === null ? "" : localDateTime(toMs),
    }
    setFilters(next)
  }

  function loadView(id: string) {
    if (!id) {
      dispatch({ type: "new-view" })
      setSavedViewName("")
      return
    }
    const view = views.data?.find((item) => item.id === id)
    if (!view) return
    dispatch({ type: "load-view", view })
    setFilters(filterDraft(view.query))
    setSavedViewName(view.name)
  }

  function submitBudget(event: FormEvent) {
    event.preventDefault()
    if (budgetSubmission.current || deleteBudget.isPending) return
    setBudgetValidation(null)
    const parsed = usageBudgetCreateSchema.safeParse({
      name: budget.name,
      enabled: budget.enabled,
      scope: budgetScope(budget),
      threshold: budgetThreshold(budget),
      action: budget.action,
      reset: budgetReset(budget),
    })
    if (!parsed.success) {
      setBudgetValidation(parsed.error.issues.map((issue) => issue.message).join(" "))
      return
    }
    const definition = parsed.data
    budgetSubmission.current = budget
    if (budget.id && budget.expectedVersion) {
      updateBudget.mutate({ id: budget.id, expectedVersion: budget.expectedVersion, ...definition })
    } else {
      createBudget.mutate(definition)
    }
  }

  const budgetPending = createBudget.isPending || updateBudget.isPending || deleteBudget.isPending

  return (
    <section
      className="space-y-4 rounded-xl border border-border bg-foreground/[0.02] p-4"
      aria-label={ADVANCED_USAGE_A11Y.explorer}
      data-dev-usage-section="advanced-explorer"
    >
      <div>
        <h4 className="text-sm font-semibold text-foreground">Advanced explorer</h4>
        <p className="mt-1 text-xs text-muted-foreground">
          Aggregates reconcile to normalized facts. Estimated and unknown values remain explicit.
        </p>
      </div>

      <form
        onSubmit={applyFilters}
        className="grid grid-cols-1 gap-3 md:grid-cols-3"
        aria-label={ADVANCED_USAGE_A11Y.filters}
      >
        <FilterSelect
          label="Scope"
          value={filters.scopeType}
          options={[
            "global",
            "provider-account",
            "project",
            "task",
            "chat",
            "automation",
            "orchestration",
            "run",
          ]}
          onChange={(scopeType) =>
            setFilters({ ...filters, scopeType: scopeType as FilterDraft["scopeType"] })
          }
        />
        {filters.scopeType === "provider-account" ? (
          <>
            <FilterInput
              label="Scope provider"
              required
              value={filters.scopeProviderId}
              onChange={(scopeProviderId) => setFilters({ ...filters, scopeProviderId })}
            />
            <FilterInput
              label="Scope account"
              value={filters.scopeAccountTag}
              onChange={(scopeAccountTag) => setFilters({ ...filters, scopeAccountTag })}
            />
          </>
        ) : filters.scopeType !== "global" ? (
          <FilterInput
            label="Scope ID"
            required
            value={filters.scopeId}
            onChange={(scopeId) => setFilters({ ...filters, scopeId })}
          />
        ) : null}
        <FilterInput
          label="Providers"
          hint="Comma separated"
          value={filters.providerIds}
          onChange={(providerIds) => setFilters({ ...filters, providerIds })}
        />
        <FilterInput
          label="Accounts"
          hint="Comma separated"
          value={filters.accountTags}
          onChange={(accountTags) => setFilters({ ...filters, accountTags })}
        />
        <FilterInput
          label="Harnesses"
          hint="Comma separated"
          value={filters.harnesses}
          onChange={(harnesses) => setFilters({ ...filters, harnesses })}
        />
        <FilterInput
          label="Models"
          hint="Comma separated"
          value={filters.models}
          onChange={(models) => setFilters({ ...filters, models })}
        />
        <FilterInput
          label="Sources"
          hint="Comma separated"
          value={filters.sources}
          onChange={(sources) => setFilters({ ...filters, sources })}
        />
        <fieldset className="space-y-1 text-xs">
          <legend className="text-muted-foreground">Quality</legend>
          <div className="flex flex-wrap gap-2">
            {QUALITY_VALUES.map((quality) => (
              <CheckFilter
                key={quality}
                label={quality}
                checked={filters.qualities.includes(quality)}
                onChange={() =>
                  setFilters({
                    ...filters,
                    qualities: toggleValue(filters.qualities, quality),
                  })
                }
              />
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-1 text-xs md:col-span-2">
          <legend className="text-muted-foreground">Source class</legend>
          <div className="flex flex-wrap gap-2">
            {SOURCE_CLASS_VALUES.map((sourceClass) => (
              <CheckFilter
                key={sourceClass}
                label={sourceClass}
                checked={filters.sourceClasses.includes(sourceClass)}
                onChange={() =>
                  setFilters({
                    ...filters,
                    sourceClasses: toggleValue(filters.sourceClasses, sourceClass),
                  })
                }
              />
            ))}
          </div>
        </fieldset>
        <FilterInput
          label="From"
          type="datetime-local"
          value={filters.from}
          onChange={(from) => setFilters({ ...filters, from })}
        />
        <FilterInput
          label="To"
          type="datetime-local"
          value={filters.to}
          onChange={(to) => setFilters({ ...filters, to })}
        />
        <div className="flex items-end gap-1">
          {[7, 30].map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => setTimePreset(days)}
              className="rounded border border-border px-2 py-1 text-xs"
            >
              {days}d
            </button>
          ))}
          <button
            type="button"
            onClick={() => setTimePreset(null)}
            className="rounded border border-border px-2 py-1 text-xs"
          >
            All time
          </button>
        </div>
        <FilterSelect
          label="Group by"
          value={state.query.groupBy}
          options={[
            "none",
            "provider-account",
            "project",
            "task",
            "chat",
            "automation",
            "orchestration",
            "run",
            "harness",
            "model",
            "source",
            "source-class",
            "quality",
          ]}
          onChange={(groupBy) =>
            dispatch({
              type: "query",
              query: usageRollupQuerySchema.parse({ ...state.query, groupBy, cursor: null }),
            })
          }
        />
        <FilterSelect
          label="Time bucket"
          value={state.query.bucket}
          options={["none", "hour", "day", "week", "month"]}
          onChange={(bucket) =>
            dispatch({
              type: "query",
              query: usageRollupQuerySchema.parse({ ...state.query, bucket, cursor: null }),
            })
          }
        />
        <FilterSelect
          label="Metric"
          value={state.metric}
          options={["cost-usd-micros", "total-tokens", "request-count"]}
          onChange={(metric) => dispatch({ type: "metric", metric: metric as UsageExplorerMetric })}
        />
        <button
          type="submit"
          className="rounded border border-border bg-background px-3 py-2 text-xs font-medium hover:bg-foreground/5"
        >
          Apply filters
        </button>
      </form>

      <NamedCodexSubscription />
      <CodexRolloutUsage fromMs={state.query.fromMs} toMs={state.query.toMs} />

      <div className="flex flex-wrap items-end gap-2 rounded border border-border bg-background p-3">
        <FilterSelect
          label="Saved views"
          value={state.selectedViewId ?? ""}
          options={["", ...(views.data?.map((view) => view.id) ?? [])]}
          optionLabel={(id) => views.data?.find((view) => view.id === id)?.name ?? "New view"}
          onChange={loadView}
        />
        <FilterInput label="View name" value={savedViewName} onChange={setSavedViewName} />
        <button
          type="button"
          disabled={!savedViewName.trim() || saveView.isPending}
          onClick={() =>
            saveView.mutate({
              id: state.selectedViewId,
              name: savedViewName,
              query: state.query,
              metric: state.metric,
            })
          }
          className="rounded border border-border px-2 py-1.5 text-xs disabled:opacity-50"
        >
          Save view
        </button>
        <button
          type="button"
          disabled={!state.selectedViewId || deleteView.isPending}
          onClick={() => state.selectedViewId && deleteView.mutate({ id: state.selectedViewId })}
          className="rounded border border-border px-2 py-1.5 text-xs disabled:opacity-50"
        >
          Delete view
        </button>
      </div>

      {explorer.isLoading ? (
        <p className="text-xs text-muted-foreground">Loading filtered aggregates…</p>
      ) : explorer.error ? (
        <p role="alert" className="text-xs text-destructive">
          Explorer query failed: {explorer.error.message}
        </p>
      ) : rollup ? (
        <>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <button
              type="button"
              onClick={() => dispatch({ type: "aggregate", key: "totals" })}
              aria-pressed={state.selectedAggregateKey === "totals"}
              className="rounded border border-border bg-background p-3 text-left"
            >
              <span className="block text-xs text-muted-foreground">Filtered total</span>
              <span className="block text-lg font-semibold">
                {truthfulMetric(rollup.totals.metrics, state.metric, rollup.totals.quality)}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {qualityCopy(rollup.totals.quality).label} · {rollup.totals.factIds.length} facts
              </span>
            </button>
            <div className="rounded border border-border bg-background p-3 md:col-span-2">
              <p className="text-xs font-medium">Reconciliation</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {rollup.reconciliation.rawFactCount} raw facts ·{" "}
                {rollup.reconciliation.contributingFactCount} contributing ·{" "}
                {rollup.reconciliation.suppressedMetricCount} overlapping metrics suppressed
              </p>
            </div>
          </div>

          <div
            className="space-y-2 rounded border border-border bg-background p-3"
            role="group"
            aria-label={ADVANCED_USAGE_A11Y.chart}
          >
            {rollup.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">No grouped aggregates match.</p>
            ) : (
              rollup.items.map((item) => {
                const value = metricValue(item.metrics, state.metric) ?? 0
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => dispatch({ type: "aggregate", key: item.key })}
                    aria-label={`Show ${item.factIds.length} supporting facts for ${item.label ?? item.value}: ${truthfulMetric(item.metrics, state.metric, item.quality)}`}
                    aria-pressed={state.selectedAggregateKey === item.key}
                    className="grid w-full grid-cols-[minmax(7rem,12rem)_1fr_auto] items-center gap-2 text-left text-xs"
                  >
                    <span className="truncate">{item.label ?? item.value}</span>
                    <span className="h-3 rounded bg-foreground/5">
                      <span
                        className="block h-3 rounded bg-foreground/40"
                        style={{ width: `${Math.max(2, (value / chartMax) * 100)}%` }}
                      />
                    </span>
                    <span>{truthfulMetric(item.metrics, state.metric, item.quality)}</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="overflow-x-auto rounded border border-border bg-background">
            <table className="w-full text-xs" aria-label={ADVANCED_USAGE_A11Y.table}>
              <caption className="sr-only">
                Every aggregate includes a supporting-facts action.
              </caption>
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th scope="col" className="p-2 text-left">
                    Aggregate
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Value
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Quality
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Provenance
                  </th>
                </tr>
              </thead>
              <tbody>
                {rollup.items.map((item) => (
                  <tr key={item.key} className="border-b border-border/50">
                    <th scope="row" className="p-2 text-left font-normal">
                      {item.label ?? item.value}
                    </th>
                    <td className="p-2">
                      {truthfulMetric(item.metrics, state.metric, item.quality)}
                    </td>
                    <td className="p-2">{qualityCopy(item.quality).label}</td>
                    <td className="p-2">
                      <button
                        type="button"
                        onClick={() => dispatch({ type: "aggregate", key: item.key })}
                        className="underline underline-offset-2"
                      >
                        Show {item.factIds.length} facts
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <div
        className="rounded border border-border bg-background p-3"
        aria-label={ADVANCED_USAGE_A11Y.insights}
      >
        <p className="text-xs font-medium">Insight quality</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {insight.data
            ? insightCopy(insight.data)
            : insight.error
              ? "Insight unavailable."
              : "Loading insight…"}
        </p>
      </div>

      <div className="space-y-2" aria-label={ADVANCED_USAGE_A11Y.facts} aria-live="polite">
        <div>
          <h5 className="text-xs font-medium">Supporting facts and provenance</h5>
          <p className="text-xs text-muted-foreground">
            {selectedQualityCopy.label}: {selectedQualityCopy.description}
          </p>
        </div>
        {selectedFacts.length === 0 ? (
          <p className="text-xs text-muted-foreground">No contributing facts for this aggregate.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-border bg-background">
            <table className="w-full text-xs">
              <caption className="sr-only">
                Raw normalized facts supporting the selected aggregate.
              </caption>
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th scope="col" className="p-2 text-left">
                    Fact
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Provider / account
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Source
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Value
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Quality / estimate inputs
                  </th>
                  <th scope="col" className="p-2 text-left">
                    Attribution
                  </th>
                </tr>
              </thead>
              <tbody>
                {selectedFacts.map((fact) => (
                  <tr key={fact.id} className="border-b border-border/50 align-top">
                    <th scope="row" className="p-2 text-left font-mono font-normal">
                      {fact.id}
                    </th>
                    <td className="p-2">
                      {fact.providerId} /{" "}
                      {fact.accountTag === ONWATCH_UNASSIGNED_ACCOUNT
                        ? "Unassigned onWatch history"
                        : fact.accountTag || "default"}
                    </td>
                    <td className="p-2">
                      {fact.source} · {fact.sourceClass}
                    </td>
                    <td className="p-2">
                      {truthfulMetric(fact.metrics, state.metric, fact.quality)}
                    </td>
                    <td className="p-2">
                      {qualityCopy(fact.quality).label}
                      {fact.quality === "estimated" && (
                        <span className="block text-muted-foreground">
                          Pricing {fact.provenance.pricingVersion ?? "version unavailable"}; exact
                          cost unavailable.
                        </span>
                      )}
                    </td>
                    <td className="p-2 text-muted-foreground">
                      {fact.attribution.projectName ??
                        fact.attribution.projectId ??
                        "Unknown project"}
                      {fact.attribution.taskName ? ` · ${fact.attribution.taskName}` : ""}
                      {fact.attribution.runId ? ` · run ${fact.attribution.runId}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <details className="rounded border border-border bg-background p-3">
        <summary className="cursor-pointer text-xs font-medium">Scoped budgets</summary>
        <div className="mt-3 space-y-3" aria-label={ADVANCED_USAGE_A11Y.budgets}>
          {budgetValidation && (
            <p role="alert" className="text-xs text-destructive">
              {budgetValidation}
            </p>
          )}
          <form
            aria-busy={budgetPending}
            onSubmit={submitBudget}
            className="grid grid-cols-1 gap-2 md:grid-cols-4"
          >
            <FilterInput
              label="Budget name"
              required
              value={budget.name}
              onChange={(name) => setBudget({ ...budget, name })}
            />
            <FilterSelect
              label="Budget scope"
              value={budget.scopeType}
              options={[
                "global",
                "provider-account",
                "project",
                "task",
                "automation",
                "orchestration",
              ]}
              onChange={(scopeType) => {
                const nextScope = scopeType as BudgetDraft["scopeType"]
                const providerAccount = nextScope === "provider-account"
                setBudget({
                  ...budget,
                  scopeType: nextScope,
                  action: providerAccount ? "soft-alert" : budget.action,
                  thresholdType:
                    !providerAccount && budget.thresholdType === "quota-percent-micros"
                      ? "cost-usd-micros"
                      : budget.thresholdType,
                  resetType:
                    providerAccount && !["none", "provider-cycle"].includes(budget.resetType)
                      ? "none"
                      : !providerAccount && budget.resetType === "provider-cycle"
                        ? "none"
                        : budget.resetType,
                })
              }}
            />
            {budget.scopeType === "provider-account" ? (
              <>
                <FilterInput
                  label="Provider"
                  required
                  value={budget.providerId}
                  onChange={(providerId) => setBudget({ ...budget, providerId })}
                />
                <FilterInput
                  label="Account"
                  value={budget.accountTag}
                  onChange={(accountTag) => setBudget({ ...budget, accountTag })}
                />
              </>
            ) : budget.scopeType !== "global" ? (
              <FilterInput
                label="Scope ID"
                required
                value={budget.scopeId}
                onChange={(scopeId) => setBudget({ ...budget, scopeId })}
              />
            ) : null}
            <FilterSelect
              label="Threshold"
              value={budget.thresholdType}
              options={
                budget.scopeType === "provider-account"
                  ? ["cost-usd-micros", "total-tokens", "request-count", "quota-percent-micros"]
                  : ["cost-usd-micros", "total-tokens", "request-count"]
              }
              onChange={(thresholdType) =>
                setBudget({
                  ...budget,
                  thresholdType: thresholdType as BudgetDraft["thresholdType"],
                })
              }
            />
            <FilterInput
              label={
                budget.thresholdType === "cost-usd-micros"
                  ? "Limit USD"
                  : budget.thresholdType === "quota-percent-micros"
                    ? "Limit percent"
                    : "Limit"
              }
              type="number"
              required
              value={budget.thresholdValue}
              onChange={(thresholdValue) => setBudget({ ...budget, thresholdValue })}
            />
            <FilterSelect
              label="Action"
              value={budget.action}
              options={
                budget.scopeType === "provider-account"
                  ? ["soft-alert"]
                  : ["soft-alert", "hard-stop"]
              }
              onChange={(action) => setBudget({ ...budget, action: action as UsageBudgetAction })}
            />
            <FilterSelect
              label="Reset"
              value={budget.resetType}
              options={
                budget.scopeType === "provider-account"
                  ? ["none", "provider-cycle"]
                  : ["none", "daily", "weekly", "monthly"]
              }
              onChange={(resetType) =>
                setBudget({ ...budget, resetType: resetType as BudgetDraft["resetType"] })
              }
            />
            {["daily", "weekly", "monthly"].includes(budget.resetType) && (
              <p className="self-center text-xs text-muted-foreground">
                Reset timezone: {budget.timezone}
              </p>
            )}
            <CheckFilter
              label="Enabled"
              checked={budget.enabled}
              onChange={() => setBudget({ ...budget, enabled: !budget.enabled })}
            />
            <button
              type="submit"
              disabled={budgetPending}
              className="rounded border border-border px-2 py-1.5 text-xs disabled:opacity-50"
            >
              {budgetPending ? "Saving…" : budget.id ? "Update budget" : "Create budget"}
            </button>
            {budget.id && (
              <button
                type="button"
                disabled={budgetPending}
                onClick={() => setBudget(emptyBudget(timezone))}
                className="rounded border border-border px-2 py-1.5 text-xs"
              >
                Cancel edit
              </button>
            )}
          </form>
          <ul className="divide-y divide-border rounded border border-border text-xs">
            {(budgets.data ?? []).map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <span>
                  {item.name} · {item.scope.type} · {item.action} ·{" "}
                  {item.enabled ? "enabled" : "disabled"}
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="underline"
                    disabled={budgetPending}
                    onClick={() => {
                      setBudgetValidation(null)
                      setBudget(editBudget(item, timezone))
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="underline disabled:opacity-50"
                    disabled={budgetPending}
                    onClick={() =>
                      !budgetSubmission.current &&
                      !budgetPending &&
                      deleteBudget.mutate({ id: item.id, expectedVersion: item.version })
                    }
                  >
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </details>

      <div
        className="flex flex-wrap items-center gap-2 rounded border border-border bg-background p-3"
        aria-label={ADVANCED_USAGE_A11Y.exports}
      >
        <CheckFilter
          label="Include redacted raw payload"
          checked={includeRedactedRawPayload}
          onChange={() => setIncludeRedactedRawPayload(!includeRedactedRawPayload)}
        />
        {(["csv", "json"] as const).map((format) => (
          <button
            key={format}
            type="button"
            disabled={exportUsage.isPending}
            onClick={() =>
              exportUsage.mutate({ query: state.query, format, includeRedactedRawPayload })
            }
            className="rounded border border-border px-2 py-1.5 text-xs uppercase disabled:opacity-50"
          >
            Export {format}
          </button>
        ))}
        <span className="text-xs text-muted-foreground">
          Credentials are never exported. Raw payload is omitted or redacted.
        </span>
      </div>

      {(state.statusMessage ||
        saveView.error ||
        exportUsage.error ||
        createBudget.error ||
        updateBudget.error ||
        deleteBudget.error) && (
        <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
          {saveView.error?.message ??
            exportUsage.error?.message ??
            createBudget.error?.message ??
            updateBudget.error?.message ??
            deleteBudget.error?.message ??
            state.statusMessage}
        </p>
      )}
    </section>
  )
}

function NamedCodexSubscription() {
  const accounts = trpc.codex.listNamedAccounts.useQuery()
  const account = accounts.data?.accounts.find(({ id }) => id === accounts.data?.selected)
  if (
    accounts.isError ||
    account?.status !== "ready" ||
    account.mode !== "subscription" ||
    !account.credentialRevision
  )
    return null

  return (
    <div hidden={accounts.isFetching}>
      <NamedCodexSubscriptionReport
        key={`${account.id}:${account.credentialRevision}`}
        accountId={account.id}
        credentialRevision={account.credentialRevision}
        label={account.label}
      />
    </div>
  )
}

type NamedCodexRefresh = ReturnType<typeof trpc.usage.refreshNamedCodexSubscription.useMutation>
type NamedCodexResult = Extract<NonNullable<NamedCodexRefresh["data"]>, { status: "reported" }>

function NamedCodexSubscriptionReport({
  accountId,
  credentialRevision,
  label,
}: {
  accountId: string
  credentialRevision: string
  label: string
}) {
  const [last, setLast] = useState<NamedCodexResult | null>(null)
  const [expired, setExpired] = useState(false)
  const refresh = trpc.usage.refreshNamedCodexSubscription.useMutation({
    onSuccess: (result) => {
      if (
        result.status === "reported" &&
        result.accountId === accountId &&
        result.credentialRevision === credentialRevision
      ) {
        setLast(result)
        setExpired(false)
      } else if (result.status !== "unavailable" && result.status !== "busy") {
        setLast(null)
      }
    },
    onError: () => setLast(null),
  })
  useEffect(() => {
    if (!last) return
    const timeout = setTimeout(
      () => setExpired(true),
      Math.max(0, last.capturedAtMs + 300_000 - Date.now()),
    )
    return () => clearTimeout(timeout)
  }, [last])

  const status = refresh.data?.status
  const stale = expired || status === "unavailable"
  return (
    <details className="border-t border-border pt-3 text-xs">
      <summary className="w-fit cursor-pointer rounded font-medium focus-visible:outline focus-visible:outline-2">
        Codex subscription · {label}
      </summary>
      <div className="mt-3 space-y-2">
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 hover:bg-muted focus-visible:outline focus-visible:outline-2 disabled:opacity-50"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate({ accountId, credentialRevision })}
        >
          {refresh.isPending ? "Refreshing subscription…" : "Refresh quota and banked resets"}
        </button>
        <div aria-live="polite" aria-busy={refresh.isPending} className="space-y-1 break-words">
          {status === "unverified" && <p>Could not verify this Codex subscription.</p>}
          {status === "unsupported" && (
            <p>The installed Codex version does not support this usage check.</p>
          )}
          {status === "busy" && <p>A Codex usage refresh is already running. Try again.</p>}
          {(status === "unavailable" || refresh.isError) && (
            <p>Could not refresh subscription usage. Try again.</p>
          )}
          {last && (
            <>
              <p className="text-muted-foreground">
                {stale ? "Stale · " : ""}Captured {new Date(last.capturedAtMs).toLocaleString()}
              </p>
              {([last.primary, last.secondary] as const).map(
                (window, index) =>
                  window && (
                    <p key={index}>
                      {window.windowDurationMins
                        ? `${window.windowDurationMins.toLocaleString()} min`
                        : index === 0
                          ? "Primary"
                          : "Secondary"}{" "}
                      quota window · {window.usedPercent}% used ·{" "}
                      {window.resetsAt
                        ? `Scheduled refill ${new Date(window.resetsAt * 1_000).toLocaleString()}`
                        : "Refill time unavailable"}
                    </p>
                  ),
              )}
              <p>Banked resets · {last.bankedResets?.count.toLocaleString() ?? "Not reported"}</p>
              {last.bankedResets && last.bankedResets.count > 0 && (
                <p>
                  {last.bankedResets.nextKnownExpiryMs
                    ? `Earliest reported expiration ${new Date(last.bankedResets.nextKnownExpiryMs).toLocaleString()}`
                    : "Expiration unavailable"}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </details>
  )
}

function CodexRolloutUsage({ fromMs, toMs }: { fromMs?: number; toMs?: number }) {
  const scan = trpc.usage.scanCodexRollouts.useMutation()
  const ready = fromMs !== undefined && toMs !== undefined && fromMs < toMs
  const result = scan.data
  const metrics = result
    ? ([
        ["Sessions", result.sessionCount],
        ["Input tokens including cache", result.reportedInputTokens],
        ["Uncached input tokens", result.inputTokens],
        ["Cached input tokens", result.cachedInputTokens],
        ["Output tokens", result.outputTokens],
        ["Reasoning tokens within output", result.reasoningOutputTokens],
        ["Total tokens", result.totalTokens],
      ] as const)
    : []

  return (
    <details className="border-t border-border pt-3 text-xs">
      <summary className="w-fit cursor-pointer rounded font-medium focus-visible:outline focus-visible:outline-2">
        Local Codex rollout usage
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-muted-foreground">
          Set and apply a start and end time, then scan active and archived Codex rollouts on this
          device.
        </p>
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 hover:bg-muted focus-visible:outline focus-visible:outline-2 disabled:opacity-50"
          disabled={!ready || scan.isPending}
          onClick={() => {
            if (ready) scan.mutate({ fromMs, toMs })
          }}
        >
          {scan.isPending ? "Scanning local rollouts…" : "Scan local rollouts"}
        </button>
        <div aria-live="polite" aria-busy={scan.isPending}>
          {scan.isError && <p>Could not complete the scan. Try again.</p>}
          {result && (
            <div className="space-y-2 break-words">
              <p className="text-muted-foreground">{result.host} · Codex · Account unknown</p>
              <p className="text-muted-foreground">
                <span className="inline-block">
                  {new Date(result.fromMs).toISOString()} inclusive
                </span>
                {" to "}
                <span className="inline-block">
                  {new Date(result.toMs).toISOString()} exclusive
                </span>
              </p>
              <p className="text-muted-foreground">
                Scanned {new Date(result.collectedAtMs).toLocaleString()}
              </p>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 tabular-nums sm:max-w-sm">
                {metrics.map(([label, count]) => (
                  <div key={label} className="contents">
                    <dt>{label}</dt>
                    <dd className="text-right">{count?.toLocaleString() ?? "Unavailable"}</dd>
                  </div>
                ))}
              </dl>
              <div className="space-y-1 border-y border-border py-2">
                <p className="font-medium">
                  API-equivalent estimate ·{" "}
                  {result.apiEquivalent.costUsd === null
                    ? "Unavailable"
                    : result.apiEquivalent.costUsd.toLocaleString(undefined, {
                        style: "currency",
                        currency: "USD",
                        maximumFractionDigits: 8,
                      })}
                </p>
                <p className="text-muted-foreground">
                  {result.apiEquivalent.pricedTokens.toLocaleString()} priced tokens ·{" "}
                  {result.apiEquivalent.unpricedTokens.toLocaleString()} unpriced tokens
                </p>
                <p className="text-muted-foreground">
                  {result.apiEquivalent.rate.model} Standard rate snapshot (
                  {result.apiEquivalent.rate.snapshotDate}). Per million tokens, $
                  {result.apiEquivalent.rate.inputPerMTok} uncached input, $
                  {result.apiEquivalent.rate.cachedInputPerMTok} cached input, and $
                  {result.apiEquivalent.rate.outputPerMTok} output.
                </p>
                <p className="text-muted-foreground">
                  Provider-reported speed and long-context rates unavailable in the scan.
                </p>
                <p className="text-muted-foreground">
                  Provider-reported subscription quota comes from the account's quota feed in Usage.
                </p>
              </div>
              <ul className="space-y-1 text-muted-foreground">
                {(
                  [
                    ["Active logs", result.coverage.sessions],
                    ["Archived logs", result.coverage.archived_sessions],
                  ] as const
                ).map(([label, coverage]) => (
                  <li key={label}>
                    {label} {coverage.state === "missing" ? "missing" : `· ${coverage.files} read`}
                    {coverage.state === "partial" && " · partial coverage"}
                    {coverage.skipped > 0 && ` · ${coverage.skipped} skipped`}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </details>
  )
}

function FilterInput({
  label,
  hint,
  value,
  onChange,
  type = "text",
  required = false,
}: {
  label: string
  hint?: string
  value: string
  onChange(value: string): void
  type?: string
  required?: boolean
}) {
  return (
    <label className="text-xs text-muted-foreground">
      {label}
      {hint ? ` · ${hint}` : ""}
      <input
        type={type}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-foreground"
      />
    </label>
  )
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  optionLabel = (option) => option,
}: {
  label: string
  value: string
  options: readonly string[]
  onChange(value: string): void
  optionLabel?: (option: string) => string
}) {
  return (
    <label className="text-xs text-muted-foreground">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-foreground"
      >
        {options.map((option) => (
          <option key={option || "empty"} value={option}>
            {optionLabel(option)}
          </option>
        ))}
      </select>
    </label>
  )
}

function CheckFilter({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange(): void
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <input type="checkbox" checked={checked} onChange={onChange} />
      {label}
    </label>
  )
}

function filterDraft(query: ReturnType<typeof usageRollupQuerySchema.parse>): FilterDraft {
  return {
    scopeType: query.scope.type,
    scopeId: "id" in query.scope ? query.scope.id : "",
    scopeProviderId: query.scope.type === "provider-account" ? query.scope.providerId : "",
    scopeAccountTag: query.scope.type === "provider-account" ? query.scope.accountTag : "",
    providerIds: query.providerIds?.join(", ") ?? "",
    accountTags: query.accountTags?.join(", ") ?? "",
    harnesses: query.harnesses?.join(", ") ?? "",
    models: query.models?.join(", ") ?? "",
    sources: query.sources?.join(", ") ?? "",
    qualities: query.qualities ?? [],
    sourceClasses: query.sourceClasses ?? [],
    from: query.fromMs === undefined ? "" : localDateTime(query.fromMs),
    to: query.toMs === undefined ? "" : localDateTime(query.toMs),
  }
}

function rollupScope(filters: FilterDraft): UsageRollupScope {
  if (filters.scopeType === "global") return { type: "global" }
  if (filters.scopeType === "provider-account") {
    return {
      type: "provider-account",
      providerId: filters.scopeProviderId,
      accountTag: filters.scopeAccountTag,
    }
  }
  return { type: filters.scopeType, id: filters.scopeId } as UsageRollupScope
}

function emptyBudget(timezone: string): BudgetDraft {
  return {
    id: null,
    expectedVersion: null,
    name: "",
    enabled: false,
    scopeType: "global",
    scopeId: "",
    providerId: "",
    accountTag: "",
    thresholdType: "cost-usd-micros",
    thresholdValue: "",
    action: "soft-alert",
    resetType: "none",
    timezone,
  }
}

function budgetScope(draft: BudgetDraft): UsageBudgetScope {
  if (draft.scopeType === "global") return { type: "global" }
  if (draft.scopeType === "provider-account")
    return {
      type: "provider-account",
      providerId: draft.providerId,
      accountTag: draft.accountTag || null,
    }
  const key =
    draft.scopeType === "project"
      ? "projectId"
      : draft.scopeType === "task"
        ? "taskId"
        : draft.scopeType === "automation"
          ? "automationId"
          : "orchestrationId"
  return { type: draft.scopeType, [key]: draft.scopeId } as UsageBudgetScope
}

function budgetThreshold(draft: BudgetDraft) {
  const raw = Number(draft.thresholdValue)
  const value =
    draft.thresholdType === "cost-usd-micros"
      ? Math.round(raw * 1_000_000)
      : draft.thresholdType === "quota-percent-micros"
        ? Math.round(raw * 1_000_000)
        : Math.round(raw)
  return { type: draft.thresholdType, value }
}

function budgetReset(draft: BudgetDraft): UsageBudgetReset {
  if (draft.resetType === "none" || draft.resetType === "provider-cycle")
    return { type: draft.resetType }
  return { type: draft.resetType, timezone: draft.timezone }
}

function editBudget(
  item: {
    id: string
    version: number
    name: string
    enabled: boolean
    scope: UsageBudgetScope
    threshold: { type: BudgetDraft["thresholdType"]; value: number }
    action: UsageBudgetAction
    reset: UsageBudgetReset
  },
  timezone: string,
): BudgetDraft {
  const scopeId =
    "projectId" in item.scope
      ? item.scope.projectId
      : "taskId" in item.scope
        ? item.scope.taskId
        : "automationId" in item.scope
          ? item.scope.automationId
          : "orchestrationId" in item.scope
            ? item.scope.orchestrationId
            : ""
  const divisor =
    item.threshold.type === "cost-usd-micros" || item.threshold.type === "quota-percent-micros"
      ? 1_000_000
      : 1
  return {
    id: item.id,
    expectedVersion: item.version,
    name: item.name,
    enabled: item.enabled,
    scopeType: item.scope.type,
    scopeId,
    providerId: item.scope.type === "provider-account" ? item.scope.providerId : "",
    accountTag: item.scope.type === "provider-account" ? (item.scope.accountTag ?? "") : "",
    thresholdType: item.threshold.type,
    thresholdValue: String(item.threshold.value / divisor),
    action: item.action,
    resetType: item.reset.type,
    timezone: "timezone" in item.reset ? item.reset.timezone : timezone,
  }
}

function metricValue(
  metrics: {
    costUsdMicros: number | null
    costUsdEstimatedMicros: number | null
    totalTokens: number | null
    requestCount: number | null
  },
  metric: UsageExplorerMetric,
): number | null {
  if (metric === "total-tokens") return metrics.totalTokens
  if (metric === "request-count") return metrics.requestCount
  const values = [metrics.costUsdMicros, metrics.costUsdEstimatedMicros].filter(
    (value): value is number => value !== null,
  )
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null
}

function truthfulMetric(
  metrics: Parameters<typeof metricValue>[0],
  metric: UsageExplorerMetric,
  quality: UsageRollupQuality,
): string {
  if (metric === "cost-usd-micros") {
    const amounts = []
    if (metrics.costUsdMicros !== null) {
      amounts.push(`Recorded ${formatExplorerMetric(metrics.costUsdMicros, metric)}`)
    }
    if (metrics.costUsdEstimatedMicros !== null) {
      amounts.push(`Estimated ${formatExplorerMetric(metrics.costUsdEstimatedMicros, metric)}`)
    }
    return amounts.length ? amounts.join(" · ") : "Unavailable"
  }
  const formatted = formatExplorerMetric(metricValue(metrics, metric), metric)
  return quality === "estimated"
    ? `Approximately ${formatted}`
    : quality === "unknown"
      ? `${formatted} (unknown quality)`
      : formatted
}

function toggleValue<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

function localDateTime(value: number): string {
  const date = new Date(value - new Date(value).getTimezoneOffset() * 60_000)
  return date.toISOString().slice(0, 16)
}

function downloadText(filename: string, mimeType: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
