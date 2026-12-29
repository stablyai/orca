import { BOT_WORK_TOPICS } from '../bots/settings/bot-work-intro'
import type { ExecutionHostId } from '../execution-host/execution-host'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { isPlainRecord } from '../validation/plain-record'
import { isNonEmptyString, parseExactHostId } from './window-claim-codec'
import { isPositiveSafeInteger } from '../validation/positive-safe-integer'

export const BOT_OPEN_SETTINGS_PLACES = [
  'agent',
  'permissions',
  'computer',
  'look-around',
  'tidy-up',
  'soul',
  'memory',
  'memory-history',
  'connectors',
  'who-can-ask',
  'tools',
  'skills',
  'sharing',
  ...BOT_WORK_TOPICS
] as const

export type BotOpenSettingsPlace = (typeof BOT_OPEN_SETTINGS_PLACES)[number]

const BOT_OPEN_SETTINGS_PLACE_SET: ReadonlySet<string> = new Set(BOT_OPEN_SETTINGS_PLACES)

function isBotOpenSettingsPlace(value: unknown): value is BotOpenSettingsPlace {
  return typeof value === 'string' && BOT_OPEN_SETTINGS_PLACE_SET.has(value)
}

/** An item's question to jump to in its chat. Main sets `expired` when it waited too long unread. */
export type BotOpenQuestion = {
  readonly itemUid: string
  readonly questionId: string
  readonly expired?: true
}

/** What to open inside a bot's owning window. */
export type BotOpenTarget =
  | {
      readonly kind: 'chat'
      readonly sessionId: string
      readonly draft?: string
      readonly itemId?: string
      readonly question?: BotOpenQuestion
    }
  /** No room: the one the owning window last showed. */
  | { readonly kind: 'groupRoom'; readonly roomId?: string }
  | { readonly kind: 'needsYou' }
  | { readonly kind: 'newChat' }
  | { readonly kind: 'home' }
  | {
      readonly kind: 'item'
      readonly uid: string
      readonly followChat?: true
      readonly forwardedClickAt?: number
    }
  | { readonly kind: 'itemNumber'; readonly number: number }
  | { readonly kind: 'settings'; readonly place?: BotOpenSettingsPlace }
  | { readonly kind: 'connectors'; readonly entryKey?: string }
  | { readonly kind: 'people' }
  | { readonly kind: 'web'; readonly url: string; readonly background: boolean }
  | BotOpenFileTarget

/** An item's file link, opened where the bot's workspace is; the owner re-resolves and re-confines it. */
export type BotOpenFileTarget = {
  readonly kind: 'file'
  readonly path: string
  readonly line?: number
  readonly column?: number
  readonly confined: boolean
  readonly destination?: 'editor' | 'orca-browser'
}

/** Cross-window request to open a surface of a bot in the window owning its home. */
export type BotOpenRequest = {
  readonly hostId: ExecutionHostId
  readonly homeWorkspaceKey: string
  readonly botId: string
  readonly target: BotOpenTarget
  readonly reviewId?: string
}

const MAX_FILE_PATH_LENGTH = 4096
const MAX_QUESTION_ID_LENGTH = 256

// POSIX, drive or UNC absolute, with something past the root; no control characters.
function isOpenableAbsolutePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_FILE_PATH_LENGTH &&
    !/\p{Cc}/u.test(value) &&
    /^(?:\/(?!\/*$)|[a-zA-Z]:[\\/](?![\\/]*$)|\\\\[^\\/]+[\\/][^\\/]+)/.test(value)
  )
}

function parseBotOpenFileTarget(raw: Record<string, unknown>): BotOpenFileTarget | null {
  const { path, line, column, confined, destination } = raw
  if (
    !isOpenableAbsolutePath(path) ||
    typeof confined !== 'boolean' ||
    (line !== undefined && !isPositiveSafeInteger(line)) ||
    (column !== undefined && (line === undefined || !isPositiveSafeInteger(column))) ||
    (destination !== undefined && destination !== 'editor' && destination !== 'orca-browser')
  ) {
    return null
  }
  return {
    kind: 'file',
    path,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    confined,
    ...(destination !== undefined ? { destination } : {})
  }
}

function parseBotOpenQuestion(raw: unknown): BotOpenQuestion | null {
  const isId = (value: unknown): value is string =>
    isNonEmptyString(value) && value.length <= MAX_QUESTION_ID_LENGTH
  return isPlainRecord(raw) && isId(raw.itemUid) && isId(raw.questionId)
    ? { itemUid: raw.itemUid, questionId: raw.questionId }
    : null
}

export function parseBotOpenTarget(raw: unknown): BotOpenTarget | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  switch (raw.kind) {
    case 'chat': {
      if (!isNonEmptyString(raw.sessionId)) {
        return null
      }
      if (raw.draft !== undefined && !isNonEmptyString(raw.draft)) {
        return null
      }
      if (raw.itemId !== undefined && !isNonEmptyString(raw.itemId)) {
        return null
      }
      const question = raw.question === undefined ? undefined : parseBotOpenQuestion(raw.question)
      if (question === null) {
        return null
      }
      return {
        kind: 'chat',
        sessionId: raw.sessionId,
        ...(raw.draft !== undefined ? { draft: raw.draft } : {}),
        ...(raw.itemId !== undefined ? { itemId: raw.itemId } : {}),
        ...(question ? { question } : {})
      }
    }
    case 'groupRoom':
      if (raw.roomId === undefined) {
        return { kind: 'groupRoom' }
      }
      return isNonEmptyString(raw.roomId) ? { kind: 'groupRoom', roomId: raw.roomId } : null
    case 'needsYou':
      return { kind: 'needsYou' }
    case 'newChat':
      return { kind: 'newChat' }
    case 'home':
      return { kind: 'home' }
    case 'item':
      if (
        !isNonEmptyString(raw.uid) ||
        (raw.followChat !== undefined && raw.followChat !== true) ||
        (raw.forwardedClickAt !== undefined && !isPositiveSafeInteger(raw.forwardedClickAt))
      ) {
        return null
      }
      return {
        kind: 'item',
        uid: raw.uid,
        ...(raw.followChat ? { followChat: raw.followChat } : {}),
        ...(raw.forwardedClickAt !== undefined ? { forwardedClickAt: raw.forwardedClickAt } : {})
      }
    case 'itemNumber':
      return typeof raw.number === 'number' && Number.isSafeInteger(raw.number) && raw.number > 0
        ? { kind: 'itemNumber', number: raw.number }
        : null
    case 'settings': {
      if (raw.place !== undefined && !isBotOpenSettingsPlace(raw.place)) {
        return null
      }
      return raw.place !== undefined ? { kind: 'settings', place: raw.place } : { kind: 'settings' }
    }
    case 'connectors': {
      if (raw.entryKey !== undefined && !isNonEmptyString(raw.entryKey)) {
        return null
      }
      return raw.entryKey !== undefined
        ? { kind: 'connectors', entryKey: raw.entryKey }
        : { kind: 'connectors' }
    }
    case 'people':
      return { kind: 'people' }
    case 'file':
      return parseBotOpenFileTarget(raw)
    case 'web': {
      const { url, background } = raw
      if (
        typeof url !== 'string' ||
        url.length > 16384 ||
        /\p{Cc}/u.test(url) ||
        !/^https?:\/\//i.test(url) ||
        typeof background !== 'boolean' ||
        Object.keys(raw).some((key) => !['kind', 'url', 'background'].includes(key))
      ) {
        return null
      }
      try {
        return new URL(url).hostname ? { kind: 'web', url, background } : null
      } catch {
        return null
      }
    }
    default:
      return null
  }
}

export function parseBotOpenRequest(raw: unknown): BotOpenRequest | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (
    !hostId ||
    !isNonEmptyString(raw.homeWorkspaceKey) ||
    parseWorkspaceKey(raw.homeWorkspaceKey)?.type !== 'folder' ||
    !isNonEmptyString(raw.botId)
  ) {
    return null
  }
  const target = parseBotOpenTarget(raw.target)
  const reviewId = raw.reviewId
  if (reviewId !== undefined && (!isNonEmptyString(reviewId) || reviewId.length > 64)) {
    return null
  }
  return target
    ? {
        hostId,
        homeWorkspaceKey: raw.homeWorkspaceKey,
        botId: raw.botId,
        target,
        ...(reviewId ? { reviewId } : {})
      }
    : null
}
