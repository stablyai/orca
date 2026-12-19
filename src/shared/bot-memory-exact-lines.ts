import { restoreExactBotMemoryRows } from './bot-memory-exact-placement'
import type { BotMemoryExactPlacement } from './bot-memory-change-types'
import {
  type BotMemoryChange,
  type BotMemoryLine,
  botMemoryLineKey,
  parseBotMemoryFacts
} from './bot-memory-lines'
import type { BotMemoryHistoryRow } from './bots/bot-memory-history'

type MemoryRow = BotMemoryLine & {
  ending: '\n' | '\r\n' | ''
  fact: boolean
  occurrence: number
  following: string | null
}

function memoryRows(text: string): MemoryRow[] {
  const facts = new Set(parseBotMemoryFacts(text).map(({ line }) => line))
  const endings = text.match(/\r?\n/g) ?? []
  const seen = new Map<string, number>()
  let previous: string | null = null
  const rows = text
    .split(/\r?\n/)
    .map((line, index) => {
      const ending = endings[index] === '\r\n' ? '\r\n' : endings[index] === '\n' ? '\n' : ''
      const fact = facts.has(index)
      const occurrence = seen.get(line) ?? 0
      if (fact) {
        seen.set(line, occurrence + 1)
      }
      const row: MemoryRow = { line, after: previous, ending, fact, occurrence, following: null }
      if (line.trim() !== '') {
        previous = line
      }
      return row
    })
    .filter(({ line, ending }) => line !== '' || ending !== '')
  let following: string | null = null
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    rows[index].following = following
    if (rows[index].line.trim() !== '') {
      following = rows[index].line
    }
  }
  return rows
}

function counts(lines: readonly BotMemoryLine[]): Map<string, number> {
  const result = new Map<string, number>()
  for (const { line } of lines) {
    result.set(line, (result.get(line) ?? 0) + 1)
  }
  return result
}

function factLines(text: string): BotMemoryLine[] {
  return memoryRows(text).flatMap(
    ({ fact, occurrence: _occurrence, following: _following, ...line }) => (fact ? [line] : [])
  )
}

function surplusRows(rows: MemoryRow[], other: MemoryRow[]): Set<number> {
  const keys: ((row: MemoryRow) => string)[] = [
    ({ line, ending, after, following }) => JSON.stringify([line, ending, after, following]),
    ({ line, ending }) => JSON.stringify([line, ending]),
    ({ line }) => line
  ]
  const remaining = keys.map((key) => {
    const counts = new Map<string, number>()
    for (const row of other) {
      if (row.fact) {
        const value = key(row)
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
    }
    return counts
  })
  const matched = new Set<number>()
  // Finish each stronger pass globally before a weaker match can consume its surviving copy.
  keys.forEach((key, level) => {
    rows.forEach((row, index) => {
      if (!row.fact || matched.has(index) || (remaining[level].get(key(row)) ?? 0) <= 0) {
        return
      }
      matched.add(index)
      for (let weaker = level; weaker < keys.length; weaker += 1) {
        const value = keys[weaker](row)
        remaining[weaker].set(value, (remaining[weaker].get(value) ?? 0) - 1)
      }
    })
  })
  return new Set(rows.flatMap(({ fact }, index) => (fact && !matched.has(index) ? [index] : [])))
}

/** Exact history retains occurrences. `written` may rewrite each `after` row's source tag,
 *  but must preserve row positions: it cannot insert or delete rows. */
export function exactBotMemoryChange(
  before: string,
  after: string,
  written = after
): BotMemoryChange {
  const beforeRows = memoryRows(before),
    afterRows = memoryRows(after)
  const writtenRows = written === after ? afterRows : memoryRows(written)
  if (writtenRows.length !== afterRows.length) {
    throw new Error('Memory tagging must preserve row positions.')
  }
  const addedRows = surplusRows(afterRows, beforeRows)
  const removedRows = surplusRows(beforeRows, afterRows)
  const afterCounts = counts(writtenRows.filter(({ fact }) => fact))
  const retained =
    written === after ? null : writtenRows.filter((_row, index) => !addedRows.has(index))
  const exactPlacements: BotMemoryExactPlacement[] = []
  const only = (rows: MemoryRow[], selected: Set<number>, observed = rows): BotMemoryLine[] => {
    const kept = retained ?? rows.filter((_row, index) => !selected.has(index))
    const gaps = new Map<number, number>()
    let at = 0
    return rows.flatMap((_entry, row) => {
      if (!selected.has(row)) {
        at += 1
        return []
      }
      const { line, after: previous, ending, occurrence, following } = observed[row]
      let placement = gaps.get(at)
      if (placement === undefined) {
        placement = exactPlacements.length
        const bytes = (entry: MemoryRow | undefined): string | null =>
          entry ? entry.line + entry.ending : null
        exactPlacements.push({ at, before: bytes(kept[at - 1]), after: bytes(kept[at]) })
        gaps.set(at, placement)
      }
      return [
        {
          line,
          after: previous,
          ending,
          exact: {
            row,
            occurrence,
            remaining: afterCounts.get(line) ?? 0,
            placement,
            following
          }
        }
      ]
    })
  }
  const added = only(afterRows, addedRows, writtenRows),
    removed = only(beforeRows, removedRows)
  return { match: 'exact-line', added, removed, exactPlacements }
}

export function exactBotMemoryForget(
  file: string,
  record: string | null,
  line: string
): BotMemoryChange | null {
  const removed = factLines(file).filter((entry) => entry.line === line)
  if (removed.length === 0) {
    return null
  }
  return {
    match: 'exact-line',
    added: [],
    // Clear cached copies too, but only confirmed disk removals become history.
    removed: [...removed, ...factLines(record ?? '').filter((entry) => entry.line === line)]
  }
}

export function applyExactBotMemoryChange(text: string, change: BotMemoryChange): string {
  const gone = counts(change.removed.filter(({ exact }) => exact === undefined))
  const selected = new Map<string, Set<number>>()
  for (const { line, exact } of change.removed) {
    if (exact) {
      const occurrences = selected.get(line) ?? new Set<number>()
      occurrences.add(exact.occurrence)
      selected.set(line, occurrences)
    }
  }
  const rows = memoryRows(text)
  const kept = rows.filter(({ line, fact, occurrence }) => {
    if (fact && selected.get(line)?.has(occurrence)) {
      return false
    }
    const remaining = gone.get(line) ?? 0
    if (!fact || remaining <= 0) {
      return true
    }
    gone.set(line, remaining - 1)
    return false
  })
  if (kept.length === rows.length && change.added.length === 0) {
    return text
  }
  const eol = rows.find(({ ending }) => ending !== '')?.ending || '\n'
  return restoreExactBotMemoryRows(kept, change.added, change.exactPlacements, eol)
}

/** Tagging changes no row count, so its selected rows name the same original file rows. */
export function removeBotMemoryRows(text: string, selected: ReadonlySet<number>): string {
  return memoryRows(text)
    .filter(({ fact }, index) => !fact || !selected.has(index))
    .map(({ line, ending }) => line + ending)
    .join('')
}

/** Later broad edits protect their whole fact; later exact edits protect only their raw line. */
export function undoExactBotMemoryChange(
  row: BotMemoryHistoryRow,
  later: readonly BotMemoryHistoryRow[],
  file: string,
  record: string | null
): BotMemoryChange | null {
  const exact = new Set<string>()
  const words = new Set<string | null>()
  for (const { change } of later) {
    for (const line of [...change.added, ...change.removed]) {
      if (change.match === 'exact-line') {
        exact.add(line.line)
      } else {
        words.add(botMemoryLineKey(line))
      }
    }
  }
  const untouched = (line: BotMemoryLine): boolean =>
    !exact.has(line.line) && !words.has(botMemoryLineKey(line))
  const fileRows = memoryRows(file)
  const recordRows = record === null ? null : memoryRows(record)
  const fromFile = counts(fileRows.filter(({ fact }) => fact))
  const fromRecord = recordRows === null ? null : counts(recordRows.filter(({ fact }) => fact))
  const available = new Map(fromFile)
  for (const [line, copies] of fromRecord ?? []) {
    available.set(line, Math.max(copies, available.get(line) ?? 0))
  }
  const present = new Set(available.keys())
  const unchanged = (line: string, copies: number): boolean =>
    (fromFile.get(line) ?? 0) === copies &&
    (fromRecord === null || (fromRecord.get(line) ?? 0) === copies)
  const expected = counts(row.change.added)
  const exactExpected = new Map(
    row.change.added.flatMap(({ line, exact }) => (exact ? [[line, exact.remaining] as const] : []))
  )
  // Extra identical copies cannot be attributed to this history row.
  const extra = new Set(
    [...expected].flatMap(([line, copies]) => {
      const live = available.get(line) ?? 0
      return (exactExpected.has(line) ? !unchanged(line, exactExpected.get(line)!) : live > copies)
        ? [line]
        : []
    })
  )
  const sameOccurrence = (rows: readonly MemoryRow[], line: BotMemoryLine): boolean => {
    if (!line.exact) {
      return true
    }
    const live = rows[line.exact.row]
    return (
      live?.fact === true &&
      live.line === line.line &&
      live.ending === line.ending &&
      live.after === line.after &&
      live.occurrence === line.exact.occurrence &&
      (line.exact.following === undefined
        ? fromFile.get(line.line) === 1
        : live.following === line.exact.following)
    )
  }
  const occurrenceKey = (line: BotMemoryLine, occurrence: number): string =>
    JSON.stringify([line.line, line.ending, line.after, occurrence])
  // The cache can have different physical rows; removals address its raw occurrence ordinals.
  const cachedOccurrences =
    recordRows === null
      ? null
      : new Set(
          recordRows.filter(({ fact }) => fact).map((line) => occurrenceKey(line, line.occurrence))
        )
  for (const line of row.change.added) {
    const cacheMismatch =
      line.exact !== undefined &&
      cachedOccurrences !== null &&
      !cachedOccurrences.has(occurrenceKey(line, line.exact.occurrence))
    if (!sameOccurrence(fileRows, line) || cacheMismatch) {
      extra.add(line.line)
    }
  }
  const live = row.change.added.filter((line) => {
    const copies = available.get(line.line) ?? 0
    if (!untouched(line) || extra.has(line.line) || copies === 0) {
      return false
    }
    available.set(line.line, copies - 1)
    return true
  })
  const added =
    live.length < row.change.added.length
      ? []
      : row.change.removed.filter(
          (line) =>
            untouched(line) &&
            (line.exact ? unchanged(line.line, line.exact.remaining) : !present.has(line.line))
        )
  return added.length === 0 && live.length === 0
    ? null
    : { match: 'exact-line', added, removed: live, exactPlacements: row.change.exactPlacements }
}
