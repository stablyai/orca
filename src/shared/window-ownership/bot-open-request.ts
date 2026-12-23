import type { ExecutionHostId } from '../execution-host/execution-host'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { isNonEmptyString, isPlainObject, parseExactHostId } from './window-claim-codec'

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
  'sharing'
] as const

export type BotOpenSettingsPlace = (typeof BOT_OPEN_SETTINGS_PLACES)[number]

const BOT_OPEN_SETTINGS_PLACE_SET: ReadonlySet<string> = new Set(BOT_OPEN_SETTINGS_PLACES)

function isBotOpenSettingsPlace(value: unknown): value is BotOpenSettingsPlace {
  return typeof value === 'string' && BOT_OPEN_SETTINGS_PLACE_SET.has(value)
}

/** What to open inside a bot's owning window. */
export type BotOpenTarget =
  | {
      readonly kind: 'chat'
      readonly sessionId: string
      readonly draft?: string
      readonly itemId?: string
    }
  | { readonly kind: 'groupRoom'; readonly roomId: string }
  | { readonly kind: 'needsYou' }
  | { readonly kind: 'newChat' }
  | { readonly kind: 'home' }
  | { readonly kind: 'item'; readonly uid: string }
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
  readonly locator?: string
  readonly confined: boolean
  readonly destination?: 'editor' | 'orca-browser'
}

export type BotOpenTargetKind = BotOpenTarget['kind']

/** Cross-window request to open a surface of a bot in the window owning its home. */
export type BotOpenRequest = {
  readonly hostId: ExecutionHostId
  readonly homeWorkspaceKey: string
  readonly botId: string
  readonly target: BotOpenTarget
  readonly reviewId?: string
}

const MAX_FILE_PATH_LENGTH = 4096
const MAX_FILE_LOCATOR_LENGTH = 1024

function isValidBotFileLocator(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FILE_LOCATOR_LENGTH) {
    return false
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return false
    }
  }
  return true
}

// POSIX, drive or UNC absolute, with something past the root; no control characters.
function isOpenableAbsolutePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_FILE_PATH_LENGTH &&
    !/\p{Cc}/u.test(value) &&
    /^(?:\/(?!\/*$)|[a-zA-Z]:[\\/](?![\\/]*$)|\\\\[^\\/]+[\\/][^\\/]+)/.test(value)
  )
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function parseBotOpenFileTarget(raw: Record<string, unknown>): BotOpenFileTarget | null {
  const { path, line, column, locator, confined, destination } = raw
  if (
    !isOpenableAbsolutePath(path) ||
    typeof confined !== 'boolean' ||
    (line !== undefined && !isPositiveSafeInteger(line)) ||
    (column !== undefined && (line === undefined || !isPositiveSafeInteger(column))) ||
    (locator !== undefined && !isValidBotFileLocator(locator)) ||
    (destination !== undefined && destination !== 'editor' && destination !== 'orca-browser')
  ) {
    return null
  }
  return {
    kind: 'file',
    path,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(locator !== undefined ? { locator } : {}),
    confined,
    ...(destination !== undefined ? { destination } : {})
  }
}

export function parseBotOpenTarget(raw: unknown): BotOpenTarget | null {
  if (!isPlainObject(raw)) {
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
      return {
        kind: 'chat',
        sessionId: raw.sessionId,
        ...(raw.draft !== undefined ? { draft: raw.draft } : {}),
        ...(raw.itemId !== undefined ? { itemId: raw.itemId } : {})
      }
    }
    case 'groupRoom':
      return isNonEmptyString(raw.roomId) ? { kind: 'groupRoom', roomId: raw.roomId } : null
    case 'needsYou':
      return { kind: 'needsYou' }
    case 'newChat':
      return { kind: 'newChat' }
    case 'home':
      return { kind: 'home' }
    case 'item':
      return isNonEmptyString(raw.uid) ? { kind: 'item', uid: raw.uid } : null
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
  if (!isPlainObject(raw)) {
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
