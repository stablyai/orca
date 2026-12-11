import { botMemoryFenceOpeners } from './bot-memory-fences'
import type {
  BotMemoryExactPlacement,
  BotMemoryLine,
  BotMemoryLineEnding
} from './bot-memory-change-types'

type Row = { line: string; ending: BotMemoryLineEnding }
const bytes = (row: Row | undefined): string | null => (row ? row.line + row.ending : null)

/** Resolve each shared gap once, append restorations to buckets, then emit every row once. */
export function restoreExactBotMemoryRows(
  kept: readonly Row[],
  added: readonly BotMemoryLine[],
  placements: readonly BotMemoryExactPlacement[] | undefined,
  eol: BotMemoryLineEnding
): string {
  const openers = botMemoryFenceOpeners(kept.map(({ line }) => line))
  const anchors = new Map<string, number>()
  let tail = 0
  kept.forEach(({ line }, index) => {
    if (line.trim() !== '') {
      tail = index + 1
    }
    if (openers[index + 1] === -1) {
      anchors.set(line, index + 1)
    }
  })
  const checked = new Map<number, number | null>()
  const originalGap = (index: number | undefined): number | null => {
    if (index === undefined) {
      return null
    }
    if (checked.has(index)) {
      return checked.get(index) ?? null
    }
    const gap = placements?.[index]
    const at =
      gap &&
      gap.at <= kept.length &&
      bytes(kept[gap.at - 1]) === gap.before &&
      bytes(kept[gap.at]) === gap.after
        ? gap.at
        : null
    checked.set(index, at)
    return at
  }
  const buckets = new Map<number, Row[]>()
  for (const line of added) {
    const wanted =
      originalGap(line.exact?.placement) ??
      (line.after === null ? 0 : (anchors.get(line.after) ?? tail))
    const at = openers[wanted] === -1 ? wanted : openers[wanted]
    const bucket = buckets.get(at) ?? []
    bucket.push({ line: line.line, ending: line.ending ?? eol })
    buckets.set(at, bucket)
    if (at >= (anchors.get(line.line) ?? -1)) {
      anchors.set(line.line, at)
    }
  }
  const rows: Row[] = []
  for (let at = 0; at <= kept.length; at += 1) {
    for (const line of buckets.get(at) ?? []) {
      rows.push(line)
    }
    if (at < kept.length) {
      rows.push(kept[at])
    }
  }
  return rows
    .map(
      ({ line, ending }, index) => line + (ending === '' && index + 1 < rows.length ? eol : ending)
    )
    .join('')
}
