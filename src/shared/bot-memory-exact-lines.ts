import { botMemoryPutBack } from './bot-memory-anchors'
import {
  type BotMemoryChange,
  type BotMemoryLine,
  botMemoryLineKey,
  parseBotMemoryFacts
} from './bot-memory-lines'
import type { BotMemoryHistoryRow } from './bots/bot-memory-history'

type MemoryRow = BotMemoryLine & { ending: '\n' | '\r\n' | ''; fact: boolean }

function memoryRows(text: string): MemoryRow[] {
  const facts = new Set(parseBotMemoryFacts(text).map(({ line }) => line))
  const endings = text.match(/\r?\n/g) ?? []
  let previous: string | null = null
  return text.split(/\r?\n/).map((line, index) => {
    const ending = endings[index] === '\r\n' ? '\r\n' : endings[index] === '\n' ? '\n' : ''
    const row: MemoryRow = { line, after: previous, ending, fact: facts.has(index) }
    if (line.trim() !== '') {
      previous = line
    }
    return row
  })
}

function counts(lines: readonly BotMemoryLine[]): Map<string, number> {
  const result = new Map<string, number>()
  for (const { line } of lines) {
    result.set(line, (result.get(line) ?? 0) + 1)
  }
  return result
}

function factLines(text: string): BotMemoryLine[] {
  return memoryRows(text).flatMap(({ fact, ...line }) => (fact ? [line] : []))
}

/** Exact history retains occurrences, including identical copies and their line endings. */
export function exactBotMemoryChange(before: string, after: string): BotMemoryChange {
  const only = (from: string, other: string): BotMemoryLine[] => {
    const remaining = counts(factLines(other))
    return factLines(from).filter(({ line }) => {
      const seen = remaining.get(line) ?? 0
      remaining.set(line, seen - 1)
      return seen <= 0
    })
  }
  return { match: 'exact-line', added: only(after, before), removed: only(before, after) }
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
  const gone = counts(change.removed)
  const rows = memoryRows(text)
  const kept = rows.filter(({ line, fact }) => {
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
  const lines = kept.map(({ line }) => line)
  const putBack = botMemoryPutBack(lines)
  for (const added of change.added) {
    const at = putBack(added.line, added.after)
    const previous = kept[at - 1]
    if (previous && previous.ending === '') {
      previous.ending = eol
    }
    const ending =
      added.ending === '' && !kept.slice(at).some((row) => row.line !== '' || row.ending !== '')
        ? ''
        : added.ending || eol
    kept.splice(at, 0, { ...added, ending, fact: true })
  }
  return kept.map(({ line, ending }) => line + ending).join('')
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
  const available = counts(factLines(file))
  for (const [line, copies] of counts(factLines(record ?? ''))) {
    available.set(line, Math.max(copies, available.get(line) ?? 0))
  }
  const present = new Set(available.keys())
  const expected = counts(row.change.added)
  // Extra identical copies cannot be attributed to this history row.
  const extra = new Set(
    [...expected].flatMap(([line, copies]) => ((available.get(line) ?? 0) > copies ? [line] : []))
  )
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
      : row.change.removed.filter((line) => untouched(line) && !present.has(line.line))
  return added.length === 0 && live.length === 0
    ? null
    : { match: 'exact-line', added, removed: live }
}
