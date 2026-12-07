import type { editor } from "monaco-editor"

const separator = /\r\n|\r|\n/g
const leadingBom = /^\uFEFF+/
const historyRangeLimit = 32
const snapshotByteLimit = 4 * 1024 * 1024
const separatorKinds = ["\n", "\r", "\r\n"] as const

export function mixedMarkdownEol(raw: string) {
  const crlf = raw.includes("\r\n")
  const lf = /(^|[^\r])\n/.test(raw)
  const cr = /\r(?!\n)/.test(raw)
  if (Number(crlf) + Number(lf) + Number(cr) < 2) return null
  let count = 0
  let carriageReturns = 0
  for (const match of raw.matchAll(separator)) {
    count++
    if (match[0] !== "\n") carriageReturns++
  }
  return carriageReturns > count / 2 ? "\r\n" : "\n"
}

function sourceBody(raw: string) {
  return raw.replace(leadingBom, "")
}

function normalizeSeparators(text: string, eol: string) {
  return text.replace(eol === "\r\n" ? /\r(?!\n)|(?<!\r)\n/g : /\r\n?/g, eol)
}

function project(raw: string, eol: string) {
  return normalizeSeparators(sourceBody(raw), eol)
}

function captureSeparators(raw: string, separatorCount: number) {
  const bomCount = raw.match(leadingBom)?.[0].length ?? 0
  let packed = new Uint8Array(Math.ceil(separatorCount / 4))
  let count = 0
  for (let offset = bomCount; offset < raw.length; offset++) {
    const character = raw.charCodeAt(offset)
    if (character !== 10 && character !== 13) continue
    let kind = character === 10 ? 0 : 1
    if (character === 13 && raw.charCodeAt(offset + 1) === 10) {
      kind = 2
      offset++
    }
    const index = count >> 2
    if (index === packed.length) {
      const expanded = new Uint8Array(Math.max(8, packed.length * 2))
      expanded.set(packed)
      packed = expanded
    }
    packed[index] |= kind << ((count & 3) * 2)
    count++
  }
  const bytes = Math.ceil(count / 4)
  return { bomCount, count, packed: packed.length === bytes ? packed : packed.slice(0, bytes) }
}

type SeparatorWitness = ReturnType<typeof captureSeparators>

type WitnessRange = { first: number; last: number; witness: SeparatorWitness }

function sameWitness(left: SeparatorWitness, right: SeparatorWitness) {
  return (
    left === right ||
    (left.bomCount === right.bomCount &&
      left.count === right.count &&
      left.packed.every((byte, index) => byte === right.packed[index]))
  )
}

function restoreSeparators(value: string, eol: string, witness: SeparatorWitness) {
  const parts = ["\uFEFF".repeat(witness.bomCount)]
  let cursor = 0
  let searchFrom = 0
  for (let line = 0; line < witness.count; line++) {
    const offset = value.indexOf(eol, searchFrom)
    const separator = separatorKinds[(witness.packed[line >> 2] >> ((line & 3) * 2)) & 3]
    if (offset === -1 || separator === undefined) return null
    searchFrom = offset + eol.length
    if (separator === eol) continue
    parts.push(value.slice(cursor, offset), separator)
    cursor = searchFrom
  }
  if (value.indexOf(eol, searchFrom) !== -1) return null
  parts.push(value.slice(cursor))
  return parts.join("")
}

const startOfSource = { line: 1, rawLineStart: 0, modelLineStart: 0 }

function splice(
  raw: string,
  value: string,
  eol: string,
  changes: editor.IModelContentChange[],
  anchor: typeof startOfSource,
) {
  const body = sourceBody(raw)
  const bom = raw.slice(0, raw.length - body.length)
  const breaks = /\r\n|\r|\n/g
  const ordered = [...changes].sort((left, right) => left.rangeOffset - right.rangeOffset)
  const firstLine = ordered[0]?.range.startLineNumber ?? 1
  let { line, rawLineStart, modelLineStart } = anchor.line <= firstLine ? anchor : startOfSource
  breaks.lastIndex = rawLineStart
  let nextBreak = breaks.exec(body)
  const locate = (targetLine: number, column: number) => {
    while (line < targetLine && nextBreak) {
      modelLineStart += nextBreak.index - rawLineStart + eol.length
      rawLineStart = breaks.lastIndex
      nextBreak = breaks.exec(body)
      line++
    }
    const offset = column - 1
    if (
      line !== targetLine ||
      offset < 0 ||
      rawLineStart + offset > (nextBreak?.index ?? body.length)
    )
      return null
    return { raw: rawLineStart + offset, model: modelLineStart + offset }
  }
  const rawParts = []
  const projectedParts = []
  let cursor = 0
  let modelCursor = 0
  let previousStart = -1
  let nextAnchor = startOfSource
  for (const change of ordered) {
    const { startLineNumber, startColumn, endLineNumber, endColumn } = change.range
    const start = locate(startLineNumber, startColumn)
    if (previousStart === -1) nextAnchor = { line, rawLineStart, modelLineStart }
    const end = locate(endLineNumber, endColumn)
    if (
      !start ||
      !end ||
      start.model !== change.rangeOffset ||
      end.model - start.model !== change.rangeLength ||
      start.raw < cursor ||
      start.raw === previousStart ||
      end.raw < start.raw
    )
      return null
    const inserted = normalizeSeparators(change.text, eol)
    const replaced = value.slice(start.model, end.model)
    rawParts.push(
      body.slice(cursor, start.raw),
      inserted === replaced ? body.slice(start.raw, end.raw) : change.text,
    )
    projectedParts.push(value.slice(modelCursor, start.model), inserted)
    previousStart = start.raw
    cursor = end.raw
    modelCursor = end.model
  }
  rawParts.push(body.slice(cursor))
  // Why: Joining separate CR and LF separators would turn two lines into one CRLF.
  let endsWithCarriageReturn = false
  for (const part of rawParts) {
    if (!part) continue
    if (endsWithCarriageReturn && part.startsWith("\n")) return null
    endsWithCarriageReturn = part.endsWith("\r")
  }
  const nextBody = rawParts.join("")
  if (nextBody.startsWith("\uFEFF")) return null
  projectedParts.push(value.slice(modelCursor))
  return { raw: bom + nextBody, value: projectedParts.join(""), anchor: nextAnchor }
}

export function createMixedMarkdownProjection(raw: string, eol: string) {
  let current = raw
  let working = raw
  let displayed = project(raw, eol)
  let workingValue = displayed
  let workingAnchor = startOfSource
  let version = 0
  let currentAlternativeVersion = 0
  let batch: "edit" | "undo" | "redo" | null = null
  let model: editor.ITextModel | null = null
  const history: WitnessRange[] = []
  let workingWitness: SeparatorWitness | undefined
  const lookup = (key: number) => history.find(({ first, last }) => first <= key && key <= last)
  const historySize = () =>
    history.reduce((size, entry) => size + entry.witness.packed.byteLength, 0)
  const remember = (key: number, witness: SeparatorWitness) => {
    const previous = history.at(-1)
    if (previous && previous.last + 1 === key && sameWitness(previous.witness, witness)) {
      previous.last = key
      return previous.witness
    }
    const newest = { first: key, last: key, witness }
    history.push(newest)
    const pinned = lookup(currentAlternativeVersion)
    while (history.length > historyRangeLimit || historySize() > snapshotByteLimit) {
      const oldest = history.findIndex((range) => range !== pinned && range !== newest)
      history.splice(oldest < 0 ? 0 : oldest, 1)
    }
    return witness
  }
  const discardRedo = () => {
    while ((history.at(-1)?.first ?? 0) > currentAlternativeVersion) history.pop()
    const last = history.at(-1)
    if (last && last.last > currentAlternativeVersion) last.last = currentAlternativeVersion
  }
  const attach = (nextModel: editor.ITextModel | null) => {
    history.length = 0
    model = nextModel?.getValue() === displayed && nextModel.getEOL() === eol ? nextModel : null
    version = model?.getVersionId() ?? 0
    currentAlternativeVersion = model?.getAlternativeVersionId() ?? 0
    working = current
    workingValue = displayed
    workingAnchor = startOfSource
    batch = null
    workingWitness = model ? captureSeparators(current, model.getLineCount() - 1) : undefined
    if (workingWitness) remember(currentAlternativeVersion, workingWitness)
  }
  return {
    get raw() {
      return current
    },
    get value() {
      return displayed
    },
    attach,
    apply(
      latestRaw: string,
      liveModel: editor.ITextModel | null,
      value: string,
      event: editor.IModelContentChangedEvent,
    ) {
      const direction = event.isUndoing ? "undo" : event.isRedoing ? "redo" : "edit"
      const reverse = direction !== "edit"
      if (
        !model ||
        model !== liveModel ||
        current !== latestRaw ||
        model.getValue() !== value ||
        model.getEOL() !== eol ||
        event.isFlush ||
        event.isEolChange ||
        event.versionId <= version ||
        event.versionId > model.getVersionId() ||
        (!reverse && event.versionId !== version + 1) ||
        (event.isUndoing && event.isRedoing) ||
        (batch !== null && batch !== direction)
      )
        return { status: "stale" } as const
      const final = event.versionId === model.getVersionId()
      // Why: A coalesced native reversal only has a reliable alternative version at the final event.
      if (reverse && !final) {
        version = event.versionId
        batch = direction
        return { status: "waiting" } as const
      }
      // Why: Monaco may deliver several forward deltas after reaching the final buffer version.
      const alternate = model.getAlternativeVersionId()
      if (!reverse && final && alternate !== event.versionId) return { status: "stale" } as const
      const witness = reverse ? lookup(alternate)?.witness : undefined
      const restored = witness ? restoreSeparators(value, eol, witness) : null
      const target = reverse
        ? restored === null
          ? null
          : { raw: restored, value, anchor: startOfSource }
        : splice(working, workingValue, eol, event.changes, workingAnchor)
      if (!target || (final && target.value !== value)) return { status: "stale" } as const
      working = target.raw
      workingValue = target.value
      workingAnchor = target.anchor
      version = event.versionId
      if (witness) {
        workingWitness = witness
      } else {
        if (batch === null) discardRedo()
        const changesSeparators = event.changes.some(
          ({ range, text }) => range.startLineNumber !== range.endLineNumber || /[\r\n]/.test(text),
        )
        const nextWitness =
          changesSeparators || !workingWitness
            ? captureSeparators(target.raw, workingWitness?.count ?? 0)
            : workingWitness
        workingWitness = remember(final ? alternate : event.versionId, nextWitness)
      }
      if (!final) {
        batch = direction
        return { status: "waiting" } as const
      }
      batch = null
      currentAlternativeVersion = alternate
      current = target.raw
      displayed = value
      return { status: "applied", value: target.raw } as const
    },
    reset(nextRaw: string, liveModel: editor.ITextModel) {
      current = nextRaw
      displayed = project(nextRaw, eol)
      liveModel.setValue(displayed)
      if (liveModel.getEOL() !== eol) liveModel.setEOL(eol === "\n" ? 0 : 1)
      attach(liveModel)
    },
  }
}
