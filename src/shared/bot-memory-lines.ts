// MEMORY.md as the owner sees it: one fact per list line, optionally dated, everything else kept byte for byte.
// Orca, not the bot, writes where a fact came from after " · from: "; plain text, so any reader shows it.

import { botMemoryPutBack } from './bot-memory-anchors'
import { BOT_MEMORY_FENCE, botMemoryFenceOpeners } from './bot-memory-fences'

/** Lines of MEMORY.md a session loads at start; the rest stays on disk for the bot to read. */
export const BOT_MEMORY_INDEX_LINE_CAP = 200

export type BotMemoryFact = {
  /** Index into the file's lines, so an edit touches only this line. */
  line: number
  /** `YYYY-MM-DD`, when the line starts with one. */
  date: string | null
  text: string
  /** Where Orca saw it come from; null for the owner's own and the owner's chat. */
  source: string | null
}

const BOT_MEMORY_SOURCE_SEPARATOR = ' · from: '

const FACT_LINE = /^(\s*[-*]\s+)(.*)$/
/** The how-to line a new bot's MEMORY.md starts with (bot-home.ts), not a fact. */
export const BOT_MEMORY_SEED_INTRO =
  'One line per fact, newest first. Longer notes go in memory/<topic>.md.'
// Headings ("# x", never "#123"), table rows, HTML comments and rules (---, ***, ===, * * *).
const NOT_A_FACT = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/
// Colons and hyphens separate the date when attached or standalone; pipes separate only when
// followed by fact words. Keep :root, -20°C and --dry-run.
const DATED_TEXT =
  /^(\d{4}-\d{2}-\d{2})(?:\s*[\u2013\u2014]\s*|[:\uFF1A-]\s*|\s+[:\uFF1A-](?:\s+|$)|[|\uFF5C]\s*(?=\S)|\s+[|\uFF5C]\s+(?=\S)|\s+)(.*)$/

/** `text` without a leading `YYYY-MM-DD` and its separator, when it opens with one. */
export function stripBotMemoryDate(text: string): string {
  const trimmed = text.trim()
  const dated = DATED_TEXT.exec(trimmed)
  return dated ? dated[2] : trimmed
}

function splitLines(text: string): { lines: string[]; eol: string } {
  return { lines: text.split(/\r?\n/), eol: text.includes('\r\n') ? '\r\n' : '\n' }
}

/** The lines of MEMORY.md a session loads, and how many past the cap it leaves on disk. */
export function loadedBotMemoryLines(
  text: string,
  cap = BOT_MEMORY_INDEX_LINE_CAP
): { lines: string[]; omitted: number } {
  const lines = text.trimEnd().split(/\r?\n/)
  return { lines: lines.slice(0, cap), omitted: Math.max(0, lines.length - cap) }
}

/** How a notice says the lines past the cap it did not load. */
export function botMemoryOmittedNote(omitted: number): string {
  return `(${omitted} more ${omitted === 1 ? 'line' : 'lines'} in MEMORY.md not loaded)`
}

/** Lines of `text` past the cap that `known` does not state: what an agent knowing `known` has not
 *  been given. A fact it knows is known wherever it sits now. */
export function unknownBotMemoryLineCount(text: string, known: string): number {
  const knownFacts = botMemoryFactKeys(known)
  return lineKeys(text.trimEnd().split(/\r?\n/))
    .slice(BOT_MEMORY_INDEX_LINE_CAP)
    .filter((key) => key === null || !knownFacts.has(key)).length
}

/** Counted as the session loader counts them, so the gauge matches what the bot sees. */
export function countBotMemoryLines(text: string): number {
  const trimmed = text.trimEnd()
  if (trimmed === '') {
    return 0
  }
  let count = 1
  for (let lf = trimmed.indexOf('\n'); lf !== -1; lf = trimmed.indexOf('\n', lf + 1)) {
    count++
  }
  return count
}

type FactParts = Omit<BotMemoryFact, 'line'> & { prefix: string }

/** Each line's fact, or null: a line in a code fence is never one, whatever it looks like. */
function lineFacts(lines: readonly string[]): (FactParts | null)[] {
  const openers = botMemoryFenceOpeners(lines)
  // A fence's opener opens the place after it; its closer is in the place before it.
  return lines.map((raw, line) =>
    openers[line] === -1 && openers[line + 1] === -1 ? factParts(raw) : null
  )
}

export function parseBotMemoryFacts(text: string): BotMemoryFact[] {
  const facts: BotMemoryFact[] = []
  const { lines } = splitLines(text)
  const parts = lineFacts(lines)
  lines.forEach((_raw, line) => {
    const fact = parts[line]
    if (fact) {
      const { prefix: _prefix, ...read } = fact
      facts.push({ line, ...read })
    }
  })
  return facts
}

function factParts(raw: string): FactParts | null {
  // A list line, or any other line with words in it: every line of MEMORY.md is one fact.
  const plain = raw.trim()
  if (plain === BOT_MEMORY_SEED_INTRO || NOT_A_FACT.test(plain) || BOT_MEMORY_FENCE.test(plain)) {
    return null
  }
  const listed = FACT_LINE.exec(raw)
  const body = listed ? listed[2]?.trim() : plain
  if (!body) {
    return null
  }
  const prefix = listed ? listed[1] : (/^\s*/.exec(raw)?.[0] ?? '')
  const at = body.lastIndexOf(BOT_MEMORY_SOURCE_SEPARATOR)
  const content = at > 0 ? body.slice(0, at).trim() : body
  const source = at > 0 ? body.slice(at + BOT_MEMORY_SOURCE_SEPARATOR.length).trim() || null : null
  const dated = DATED_TEXT.exec(content)
  if (dated && dated[2].trim() === '' && source !== null) {
    // A source mark with no fact words before it ("- 2026-12-29: · from: ...") is not a real
    // provenance tag; fall back to `body` so tagBotMemoryChanges defuses it.
    const full = DATED_TEXT.exec(body)
    return {
      prefix,
      date: full?.[1] ?? null,
      text: full ? full[2].trim() : body,
      source: null
    }
  }
  return {
    prefix,
    date: dated?.[1] ?? null,
    text: dated ? dated[2].trim() : content,
    source
  }
}

/**
 * Orca's marks on the lines `after` has that `before` didn't. A fact `before` already had, however
 * the line was rewritten, keeps its old mark or none; a new one gets `label` (null: the owner's).
 * Whatever source a changed line claims is dropped either way.
 */
export function tagBotMemoryChanges(before: string, after: string, label: string | null): string {
  const earlier = new Map<string, number>()
  const known = new Map<string, string | null>()
  const was = splitLines(before).lines
  lineFacts(was).forEach((fact, index) => {
    // Only facts count as already there: a line a fence hid before is new once it is a fact.
    if (fact) {
      earlier.set(was[index], (earlier.get(was[index]) ?? 0) + 1)
    }
    if (fact && !known.has(factKey(fact.text))) {
      known.set(factKey(fact.text), fact.source)
    }
  })
  const { lines, eol } = splitLines(after)
  const facts = lineFacts(lines)
  return lines
    .map((raw, index) => {
      const seen = earlier.get(raw) ?? 0
      earlier.set(raw, seen - 1)
      const fact = seen > 0 ? null : facts[index]
      // A separator lookalike left in the text would read as a source.
      const text = fact ? singleLine(defusedSeparators(fact.text)) : ''
      if (!fact || !text) {
        return raw
      }
      const kept = known.get(factKey(fact.text))
      return factLine(fact.prefix, fact.date, text, kept === undefined ? label : kept)
    })
    .join(eol)
}

function rawWithoutSource(raw: string): string {
  const plain = raw.trim()
  const cut = plain.lastIndexOf(BOT_MEMORY_SOURCE_SEPARATOR)
  return cut > 0 ? plain.slice(0, cut).trim() : plain
}

function resolveDropBotMemoryKey(snapshots: readonly string[], fact: string): string {
  const trimmed = fact.trim()
  if (trimmed === '') {
    return ''
  }
  const wanted = factParts(`- ${trimmed.replace(/^[-*]\s+/, '')}`)
  const parsed = snapshots.map((text) => {
    const { lines } = splitLines(text)
    return { lines, facts: lineFacts(lines) }
  })
  const hasKey = (candidate: string): boolean =>
    candidate !== '' &&
    parsed.some(({ facts }) =>
      facts.some((parts) => parts !== null && factKey(parts.text) === candidate)
    )

  if (!wanted) {
    // Bare punctuation ("-", ":") hits NOT_A_FACT in factParts; match it only if a snapshot holds it.
    const bareKey = factKey(rawWithoutSource(trimmed))
    return hasKey(bareKey) ? bareKey : ''
  }

  const strippedKey = factKey(wanted.text)
  if (!/^[-*]\s+/.test(trimmed)) {
    return strippedKey
  }

  const literalKey = factKey(rawWithoutSource(trimmed))
  const hasLiteral = literalKey !== '' && literalKey !== strippedKey && hasKey(literalKey)
  const hasMatchingRawBullet = parsed.some(({ lines, facts }) =>
    lines.some(
      (raw, index) => facts[index] !== null && factKey(rawWithoutSource(raw)) === literalKey
    )
  )
  // Refuse to guess when both a literal "- 20°C" fact and a matching raw bullet line exist.
  if (hasLiteral && hasMatchingRawBullet) {
    return ''
  }
  if (hasLiteral) {
    return literalKey
  }
  // Without a date, only strip the bullet when a snapshot holds a matching raw bullet line
  // (factKey-normalized: preserves "- " vs "* ", collapses whitespace, ignores " · from: ...").
  if (wanted.date === null && !hasMatchingRawBullet) {
    return ''
  }
  return strippedKey
}

function dropBotMemoryKey(text: string, key: string): { text: string; dropped: number } {
  const { lines, eol } = splitLines(text)
  const facts = lineFacts(lines)
  const kept = lines.filter((_raw, index) => {
    const parts = facts[index]
    return key === '' || !parts || factKey(parts.text) !== key
  })
  return { text: kept.join(eol), dropped: lines.length - kept.length }
}

/** Drops one resolved target key jointly across `snapshots` so `file` and `record` stay aligned. */
export function dropBotMemoryFactFromSnapshots(
  snapshots: readonly string[],
  fact: string
): { key: string; texts: string[]; dropped: number } {
  const key = resolveDropBotMemoryKey(snapshots, fact)
  let dropped = 0
  const texts = snapshots.map((text) => {
    const next = dropBotMemoryKey(text, key)
    dropped += next.dropped
    return next.text
  })
  return { key, texts, dropped }
}

/** `text` without the lines stating `fact`, given as its words or as a whole line. */
export function dropBotMemoryFact(text: string, fact: string): { text: string; dropped: number } {
  const { texts, dropped } = dropBotMemoryFactFromSnapshots([text], fact)
  return { text: texts[0], dropped }
}

/** A fact line, and the non-blank line it followed (null: the top of the file). */
export type BotMemoryLine = {
  line: string
  after: string | null
  /** An Undo put it back in Orca's record only: the file already had the fact. */
  alreadyInFile?: boolean
}

/** What a write did to MEMORY.md's facts, by their words: dates, marks and spacing aside. */
export type BotMemoryChange = { added: BotMemoryLine[]; removed: BotMemoryLine[] }

export function isEmptyBotMemoryChange(change: BotMemoryChange): boolean {
  return change.added.length === 0 && change.removed.length === 0
}

function rawFactKey(raw: string): string | null {
  const fact = factParts(raw)
  return fact ? factKey(fact.text) : null
}

/** Each line's fact key in `text`, fences read: null for a line that states no fact. */
function lineKeys(lines: readonly string[]): (string | null)[] {
  return lineFacts(lines).map((fact) => (fact ? factKey(fact.text) : null))
}

/** The facts `text` states, by their words. */
export function botMemoryFactKeys(text: string): Set<string> {
  return new Set(lineKeys(splitLines(text).lines).flatMap((key) => key ?? []))
}

export function botMemoryLineKey({ line }: BotMemoryLine): string | null {
  return rawFactKey(line)
}

/** Both changes as one, each fact once: for a Tidy-up, which merges a fact's lines into one. */
export function mergeBotMemoryChanges(a: BotMemoryChange, b: BotMemoryChange): BotMemoryChange {
  const unique = (lines: BotMemoryLine[]): BotMemoryLine[] => {
    const seen = new Set<string | null>()
    return lines.filter((line) => {
      const key = rawFactKey(line.line)
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
  }
  return {
    added: unique([...a.added, ...b.added]),
    removed: unique([...a.removed, ...b.removed])
  }
}

/** Whether only fact lines differ (blank lines aside): what a `BotMemoryChange` can say in full. */
export function onlyBotMemoryFactsChanged(before: string, after: string): boolean {
  const others = (text: string): string[] => {
    const { lines } = splitLines(text)
    const keys = lineKeys(lines)
    return lines.flatMap((raw, index) =>
      raw.trim() !== '' && keys[index] === null ? [raw.trim()] : []
    )
  }
  const [a, b] = [others(before), others(after)]
  return a.length === b.length && a.every((line, index) => line === b[index])
}

/** Whether the lines `known` (loaded once) shares with the file stand there unchanged and in the same
 *  order, blank lines aside: a `BotMemoryChange` can't say a moved, repeated or redated line. */
export function botMemoryLinesInPlace(known: string, loaded: string, file: string): boolean {
  const shared = (text: string, other: string): string => {
    const { lines } = splitLines(text)
    const keys = lineKeys(lines)
    const otherKeys = botMemoryFactKeys(other)
    return lines
      .filter((raw, index) => raw.trim() !== '' && (!keys[index] || otherKeys.has(keys[index])))
      .map((raw) => `${raw.trimEnd()}\n`)
      .join('')
  }
  // Lines past the loaded ones were not given, or were pushed there by new ones.
  const held = shared(known, file)
  return held.startsWith(shared(loaded, known)) && shared(file, known).startsWith(held)
}

/** The facts `after` has that `before` hasn't, and the reverse. */
export function botMemoryChange(before: string, after: string): BotMemoryChange {
  const afterKeys = new Set<string | null>()
  const only = (from: string, other: string | typeof afterKeys, collect?: typeof afterKeys) => {
    const keys = typeof other === 'string' ? new Set(lineKeys(splitLines(other).lines)) : other
    const lines: BotMemoryLine[] = []
    let previous: string | null = null
    const rows = splitLines(from).lines
    const rowKeys = lineKeys(rows)
    for (let index = 0; index < rows.length; index++) {
      const key = rowKeys[index]
      collect?.add(key)
      if (key !== null && !keys.has(key)) {
        lines.push({ line: rows[index], after: previous })
      }
      previous = rows[index].trim() === '' ? previous : rows[index]
    }
    return lines
  }
  return { added: only(after, before, afterKeys), removed: only(before, afterKeys) }
}

/** `text` with `change` made: its removed facts gone, and every added line whose fact `text` doesn't
 *  still state where botMemoryPutBack puts it, so lines that differ only in date or spacing all come
 *  back. `text` itself when that changes no line, so its line endings stay as they are. */
export function applyBotMemoryChange(text: string, change: BotMemoryChange): string {
  if (isEmptyBotMemoryChange(change)) {
    return text
  }
  const gone = new Set(change.removed.map(({ line }) => rawFactKey(line)))
  const { lines, eol } = splitLines(text)
  const keys = lineKeys(lines)
  const kept = lines.filter((_raw, index) => {
    const key = keys[index]
    return key === null || !gone.has(key)
  })
  let changed = kept.length !== lines.length
  // Nothing to add reads no more of the file.
  const present = new Set(change.added.length > 0 ? lineKeys(kept) : [])
  const putBack = change.added.length > 0 ? botMemoryPutBack(kept, rawFactKey) : () => {}
  for (const added of change.added) {
    const key = rawFactKey(added.line)
    if (key === null || present.has(key)) {
      continue
    }
    putBack(added.line, added.after)
    changed = true
  }
  return changed ? kept.join(eol) : text
}

/** A source's words and its link, as Orca writes them: "Slack, Dana <https://…>". */
export function botMemorySourceLink(source: string): { text: string; url: string | null } {
  const linked = /^(.*?)\s*<(https:\/\/[^\s<>]+)>$/.exec(source)
  return linked ? { text: linked[1], url: linked[2] } : { text: source, url: null }
}

/** A fact's identity: its text without Orca's mark, spacing aside. */
function factKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function defusedSeparators(text: string): string {
  const [first = '', ...rest] = text.split('·')
  const parts = [first]
  for (const piece of rest) {
    if (piece.trimStart().slice(0, 5).toLowerCase() === 'from:') {
      parts[parts.length - 1] = parts.at(-1)?.trimEnd() ?? ''
      parts.push(` - ${piece.trimStart()}`)
    } else {
      parts.push(`·${piece}`)
    }
  }
  return parts.join('')
}

/** Where `fact` is now, matched by content, since other writes move line numbers. */
export function findBotMemoryFact(text: string, fact: BotMemoryFact): BotMemoryFact | undefined {
  const facts = parseBotMemoryFacts(text)
  const same = (entry: BotMemoryFact): boolean =>
    entry.text === fact.text && entry.date === fact.date
  return facts.find((entry) => same(entry) && entry.line === fact.line) ?? facts.find(same)
}

const LINE_BREAK = /[\r\n\v\f\u2028\u2029]/

/** One fact is one line, keeping interior spaces and tabs as written. */
function singleLine(fact: string): string {
  return fact.trim().replace(/\s+/g, (run) => (LINE_BREAK.test(run) ? ' ' : run))
}

function factLine(
  prefix: string,
  date: string | null,
  text: string,
  source: string | null = null
): string {
  const tail = source ? `${BOT_MEMORY_SOURCE_SEPARATOR}${source}` : ''
  const plain = `${prefix}${date ? `${date} ` : ''}${text}${tail}`
  if (date === null) {
    return plain
  }
  const parsed = factParts(plain)
  if (parsed?.date === date && parsed.text === text && parsed.source === (source?.trim() || null)) {
    return plain
  }
  return `${prefix}${date} - ${text}${tail}`
}

/** Rewrites one fact, keeping its bullet, date and source; an empty fact removes the line. */
export function editBotMemoryFact(text: string, fact: BotMemoryFact, nextText: string): string {
  const { lines, eol } = splitLines(text)
  const next = singleLine(defusedSeparators(nextText))
  if (next === '') {
    lines.splice(fact.line, 1)
  } else {
    const prefix = lineFacts(lines)[fact.line]?.prefix ?? '- '
    const line = factLine(prefix, fact.date, next, fact.source)
    // An undashed line edited to look like a heading or rule would stop being a fact: dash it;
    // text that is no fact even dashed ("***") leaves the line as it was.
    const dashed = factLine('- ', fact.date, next, fact.source)
    if (factParts(line)) {
      lines[fact.line] = line
    } else if (factParts(dashed)) {
      lines[fact.line] = dashed
    }
  }
  return lines.join(eol)
}

/** Newest first: above the first fact, else at the end, or above a code fence the end is in. The
 *  text as it was when it already states the fact. */
export function addBotMemoryFact(text: string, fact: string, date: string): string {
  const next = singleLine(defusedSeparators(fact))
  if (next === '') {
    return text
  }
  const { lines, eol } = splitLines(text)
  const line = factLine('- ', date, next)
  const facts = lineFacts(lines)
  const key = rawFactKey(line)
  if (facts.some((parts) => parts !== null && factKey(parts.text) === key)) {
    return text
  }
  // Above the first list line, so prose a file opens with stays first; with none, above a fence
  // left open to the end, where below it the line would read as code.
  const first = lines.findIndex((raw, index) => FACT_LINE.test(raw) && facts[index] !== null)
  const open = botMemoryFenceOpeners(lines)[lines.length]
  const at = first !== -1 ? first : open === -1 ? lines.length : open
  if (at !== lines.length) {
    lines.splice(at, 0, line)
    return lines.join(eol)
  }
  const body = text.trimEnd()
  return `${body}${body === '' ? '' : `${eol}${eol}`}${line}${eol}`
}

/** Local calendar date as `YYYY-MM-DD`. */
export function botMemoryDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
