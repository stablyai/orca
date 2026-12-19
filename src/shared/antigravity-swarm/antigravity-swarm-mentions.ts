// Word-boundary @mention, copy-prefix (@worker -> worker-1), @all, and @#channel matching
// mirroring Antigravity's swarm_board/channels.mjs.

const NAME_RUNE = /[\p{L}\p{Nd}_-]/u
const CHANNEL_NAME_RE = /^[a-z][a-z0-9-]{0,23}$/
const RESERVED_CHANNELS = new Set(['main', 'all', 'here'])

export const SWARM_MAIN_CHANNEL = 'main'
export const SWARM_ALL_CHANNELS = '*'

export type ActiveChannelPredicate = (channel: string) => boolean

function lastRuneOf(slice: string): string {
  return [...slice].at(-1) ?? ''
}

function namedToken(lowerText: string, lowerName: string): boolean {
  if (!lowerName) {
    return false
  }
  for (let i = lowerText.indexOf('@'); i !== -1; i = lowerText.indexOf('@', i + 1)) {
    if (i > 0) {
      const before = lastRuneOf(lowerText.slice(Math.max(0, i - 2), i))
      if (before && NAME_RUNE.test(before)) {
        continue
      }
    }
    if (!lowerText.startsWith(lowerName, i + 1)) {
      continue
    }
    const j = i + 1 + lowerName.length
    if (j >= lowerText.length) {
      return true
    }
    const cp = lowerText.codePointAt(j)
    if (cp === undefined || !NAME_RUNE.test(String.fromCodePoint(cp))) {
      return true
    }
  }
  return false
}

function namedMention(lowerText: string, lowerName: string): boolean {
  if (namedToken(lowerText, lowerName)) {
    return true
  }
  const match = /^(.+)-\d+$/.exec(lowerName)
  return match ? namedToken(lowerText, match[1]) : false
}

/** Returns matched member names (exact or `<prefix>` for `<prefix>-<digits>`) and whether `@all` matched. */
export function mentionsOf(
  text: string,
  names: readonly string[]
): { mentions: string[]; all: boolean } {
  const lower = String(text || '').toLowerCase()
  return {
    mentions: names.filter((n) => namedMention(lower, n.toLowerCase())),
    all: namedMention(lower, 'all')
  }
}

export function mentionsMember(text: string, name: string): boolean {
  const lower = String(text || '').toLowerCase()
  return namedMention(lower, name.toLowerCase()) || namedMention(lower, 'all')
}

/** Lowercased `@#channel` references in order of first appearance (valid names or `main`). */
export function channelMentions(text: string): string[] {
  const lower = String(text || '').toLowerCase()
  const out: string[] = []
  for (let i = lower.indexOf('@#'); i !== -1; i = lower.indexOf('@#', i + 1)) {
    if (i > 0) {
      const before = lastRuneOf(lower.slice(Math.max(0, i - 2), i))
      if (before && NAME_RUNE.test(before)) {
        continue
      }
    }
    let j = i + 2
    while (j < lower.length) {
      const cp = lower.codePointAt(j)
      if (cp === undefined) {
        break
      }
      const rune = String.fromCodePoint(cp)
      if (!NAME_RUNE.test(rune)) {
        break
      }
      j += rune.length
    }
    const name = lower.slice(i + 2, j)
    if (
      (name === SWARM_MAIN_CHANNEL ||
        (CHANNEL_NAME_RE.test(name) && !RESERVED_CHANNELS.has(name))) &&
      !out.includes(name)
    ) {
      out.push(name)
    }
  }
  return out
}

export function mentionsIn(
  text: string,
  name: string,
  set: readonly string[],
  active: ActiveChannelPredicate | null
): boolean {
  if (mentionsMember(text, name)) {
    return true
  }
  if (!active) {
    return false
  }
  const hasAll = set.includes(SWARM_ALL_CHANNELS)
  return channelMentions(text).some(
    (c) => c !== SWARM_MAIN_CHANNEL && (hasAll || set.includes(c)) && active(c)
  )
}
