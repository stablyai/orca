// Plain-text bot name matching and cross-host click target resolution for native chat mentions.
import type { ExecutionHostId } from '../../execution-host/execution-host'
import { buildSearchFoldIndex, foldSearchText } from '../../locale-lowercase-index'
import { botMentionServerHost, resolveBotMentionTargetHost } from '../chats/bot-mention-targets'

type BotPlainNameSegment =
  | { text: string; mention: false }
  | { text: string; mention: true; name: string }

export type ClickableBotMentionInput =
  | { kind: 'bound'; botId: string; server?: string; client?: string; chatId?: string }
  | { kind: 'at'; name: string }
  | { kind: 'plain'; name: string }

export type ClickableBotCandidate = {
  id: string
  name: string
  hostId: ExecutionHostId
}

type ClickableBotMentionResolution<B extends ClickableBotCandidate> =
  | { kind: 'resolved'; bot: B; chatId?: string }
  | { kind: 'ambiguous'; bots: readonly B[] }
  | { kind: 'unresolved' }

const SEPARATOR_PATTERN = /[\s\-_:'’/]/
const CJK_CHAR = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u
const UPPER_OR_NON_ASCII_OR_DIGIT = /[A-Z0-9]|[^\p{ASCII}]/u
const LEFT_BLOCKER = /[\p{L}\p{N}_/\\@.-]/u
const LEFT_CJK_BLOCKER = /[A-Za-z0-9_/\\@.-]/
const RIGHT_BLOCKER = /[\p{L}\p{N}_/\\-]/u
const RIGHT_CJK_BLOCKER = /[A-Za-z0-9_/\\-]/
const WORD_CHAR = /[\p{L}\p{N}]/u
const URL_PATTERN = /\b(?:https?|file|orca):\/\/[^\s<>()[\]"']+|\bmailto:[^\s<>()[\]"']+/gi

const GENERIC_SINGLE_WORD_NAMES = new Set([
  'admin',
  'agent',
  'assistant',
  'auto',
  'bot',
  'bots',
  'branch',
  'build',
  'chat',
  'check',
  'client',
  'code',
  'commit',
  'config',
  'create',
  'data',
  'delete',
  'deploy',
  'docs',
  'draft',
  'error',
  'file',
  'group',
  'help',
  'home',
  'info',
  'issue',
  'item',
  'items',
  'list',
  'local',
  'mail',
  'main',
  'model',
  'news',
  'note',
  'orca',
  'owner',
  'panel',
  'plan',
  'prompt',
  'pull',
  'quota',
  'remote',
  'reply',
  'report',
  'review',
  'room',
  'search',
  'server',
  'setup',
  'status',
  'sync',
  'system',
  'task',
  'team',
  'test',
  'time',
  'token',
  'update',
  'user',
  'window',
  'work'
])

const GENERIC_PHRASE_NAMES = new Set([
  'my bot',
  'new bot',
  'our bot',
  'that bot',
  'the bot',
  'this bot'
])

/** Whether a bot's display name is specific enough to linkify in bare prose without `@`. */
export function isEligiblePlainBotName(name: string): boolean {
  const trimmed = name.trim()
  if (trimmed.length < 3 || trimmed !== name) {
    return false
  }
  const hasSeparator = SEPARATOR_PATTERN.test(trimmed)
  if (hasSeparator) {
    return trimmed.length >= 4 && !GENERIC_PHRASE_NAMES.has(trimmed.toLowerCase())
  }
  if (trimmed.length < 4) {
    return false
  }
  if (GENERIC_SINGLE_WORD_NAMES.has(trimmed.toLowerCase())) {
    return false
  }
  // Single-word bare names need a capital letter, digit, or non-ASCII script so ordinary lowercase prose stays plain.
  return UPPER_OR_NON_ASCII_OR_DIGIT.test(trimmed)
}

type PreparedCandidate = {
  name: string
  folded: string
  exactCase: boolean
  startsWithCjk: boolean
  endsWithCjk: boolean
}

function prepareCandidates(names: readonly string[]): PreparedCandidate[] {
  const seen = new Set<string>()
  const prepared: PreparedCandidate[] = []
  for (const name of names) {
    if (!isEligiblePlainBotName(name)) {
      continue
    }
    const folded = foldSearchText(name)
    const exactCase = !SEPARATOR_PATTERN.test(name)
    const key = exactCase ? `exact:${name}` : `fold:${folded}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const chars = Array.from(name)
    prepared.push({
      name,
      folded,
      exactCase,
      startsWithCjk: CJK_CHAR.test(chars[0] ?? ''),
      endsWithCjk: CJK_CHAR.test(chars.at(-1) ?? '')
    })
  }
  // Longest match first so "Billing Bot" always wins over "Billing".
  prepared.sort((a, b) => b.folded.length - a.folded.length || b.name.length - a.name.length)
  return prepared
}

function findUrlRanges(text: string): [start: number, end: number][] {
  if (!text.includes(':')) {
    return []
  }
  const ranges: [number, number][] = []
  URL_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = URL_PATTERN.exec(text)) !== null) {
    ranges.push([match.index, match.index + match[0].length])
  }
  return ranges
}

function hasValidLeftBoundary(text: string, start: number, startsWithCjk: boolean): boolean {
  if (start === 0) {
    return true
  }
  const prev = text.slice(0, start)
  const lastChar = Array.from(prev.slice(-2)).at(-1) ?? ''
  return startsWithCjk ? !LEFT_CJK_BLOCKER.test(lastChar) : !LEFT_BLOCKER.test(lastChar)
}

function hasValidRightBoundary(text: string, end: number, endsWithCjk: boolean): boolean {
  if (end >= text.length) {
    return true
  }
  const next = Array.from(text.slice(end, end + 2))[0] ?? ''
  if (next === '@') {
    return false
  }
  if (next === '.') {
    const afterDot = Array.from(text.slice(end + 1, end + 3))[0] ?? ''
    return !WORD_CHAR.test(afterDot)
  }
  return endsWithCjk ? !RIGHT_CJK_BLOCKER.test(next) : !RIGHT_BLOCKER.test(next)
}

/** Splits a plain-text segment around whole-name bot mentions outside URLs, code, and paths. */
export function botPlainNameMentions(
  text: string,
  names: readonly string[]
): BotPlainNameSegment[] {
  if (!text || names.length === 0) {
    return text ? [{ text, mention: false }] : []
  }
  const candidates = prepareCandidates(names)
  if (candidates.length === 0) {
    return [{ text, mention: false }]
  }
  const foldedText = foldSearchText(text)
  const offsets = foldedText.length === text.length ? null : buildSearchFoldIndex(text)
  const starts = offsets?.originalStartByNormalizedOffset
  const ends = offsets?.originalEndByNormalizedOffset
  const urls = findUrlRanges(text)

  const segments: BotPlainNameSegment[] = []
  let plainStart = 0
  let urlIndex = 0
  let foldedCursor = 0

  while (foldedCursor < foldedText.length) {
    const origStart = starts ? starts[foldedCursor] : foldedCursor
    while (urlIndex < urls.length && urls[urlIndex][1] <= origStart) {
      urlIndex++
    }
    if (urlIndex < urls.length && urls[urlIndex][0] <= origStart) {
      const urlEnd = urls[urlIndex][1]
      if (starts) {
        while (foldedCursor < foldedText.length && starts[foldedCursor] < urlEnd) {
          foldedCursor++
        }
      } else {
        foldedCursor = urlEnd
      }
      continue
    }

    let matched: { name: string; origEnd: number; nextFolded: number } | null = null
    for (const candidate of candidates) {
      if (!foldedText.startsWith(candidate.folded, foldedCursor)) {
        continue
      }
      const nextFolded = foldedCursor + candidate.folded.length
      const origEnd = ends ? ends[nextFolded] : nextFolded
      if (origEnd === undefined || origEnd <= origStart) {
        continue
      }
      if (candidate.exactCase && text.slice(origStart, origEnd) !== candidate.name) {
        continue
      }
      if (
        !hasValidLeftBoundary(text, origStart, candidate.startsWithCjk) ||
        !hasValidRightBoundary(text, origEnd, candidate.endsWithCjk)
      ) {
        continue
      }
      matched = { name: candidate.name, origEnd, nextFolded }
      break
    }

    if (!matched) {
      foldedCursor++
      continue
    }
    if (origStart > plainStart) {
      segments.push({ text: text.slice(plainStart, origStart), mention: false })
    }
    segments.push({
      text: text.slice(origStart, matched.origEnd),
      mention: true,
      name: matched.name
    })
    plainStart = matched.origEnd
    foldedCursor = matched.nextFolded
  }

  if (plainStart < text.length) {
    segments.push({ text: text.slice(plainStart), mention: false })
  }
  return segments
}

const EMPTY_CLIENT_HOSTS: ReadonlyMap<ExecutionHostId, string> = new Map()

function dedupeCandidates<B extends ClickableBotCandidate>(candidates: readonly B[]): B[] {
  const seen = new Set<string>()
  const unique: B[] = []
  for (const bot of candidates) {
    const key = `${bot.hostId}\0${bot.id}`
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(bot)
    }
  }
  return unique
}

/** Resolves a clicked or rendered bot mention to a single bot, an ambiguous list, or unresolved. */
export function resolveClickableBotMention<B extends ClickableBotCandidate>(
  mention: ClickableBotMentionInput,
  candidates: readonly B[],
  context: {
    activeHostId: ExecutionHostId | null
    selfBotKey?: string | null
    clientHosts?: ReadonlyMap<ExecutionHostId, string>
  }
): ClickableBotMentionResolution<B> {
  const unique = dedupeCandidates(candidates)
  if (unique.length === 0) {
    return { kind: 'unresolved' }
  }

  if (mention.kind === 'bound') {
    const targetHost = resolveBotMentionTargetHost(
      context.activeHostId,
      context.clientHosts ?? EMPTY_CLIENT_HOSTS,
      { server: mention.server, client: mention.client },
      botMentionServerHost
    )
    if (targetHost !== null) {
      const bot = unique.find((entry) => entry.id === mention.botId && entry.hostId === targetHost)
      return bot
        ? { kind: 'resolved', bot, ...(mention.chatId ? { chatId: mention.chatId } : {}) }
        : { kind: 'unresolved' }
    }
    if (mention.server || mention.client) {
      return { kind: 'unresolved' }
    }
    const matching = unique.filter((entry) => entry.id === mention.botId)
    return matching.length === 1
      ? {
          kind: 'resolved',
          bot: matching[0],
          ...(mention.chatId ? { chatId: mention.chatId } : {})
        }
      : { kind: 'unresolved' }
  }

  const folded = foldSearchText(mention.name)
  const matches = unique.filter((entry) => foldSearchText(entry.name) === folded)
  if (matches.length === 0) {
    return { kind: 'unresolved' }
  }
  if (
    mention.kind === 'plain' &&
    context.selfBotKey &&
    matches.every((entry) => `${entry.hostId}:${entry.id}` === context.selfBotKey)
  ) {
    return { kind: 'unresolved' }
  }
  if (matches.length === 1) {
    return { kind: 'resolved', bot: matches[0] }
  }
  const ordered = context.activeHostId
    ? [
        ...matches.filter((entry) => entry.hostId === context.activeHostId),
        ...matches.filter((entry) => entry.hostId !== context.activeHostId)
      ]
    : matches
  return { kind: 'ambiguous', bots: ordered }
}
