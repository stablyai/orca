import type { ExecutionHostId } from '../execution-host/execution-host'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { isNonEmptyString, isPlainObject, parseExactHostId } from './window-claim-codec'

export const BOT_OPEN_SETTINGS_PLACES = [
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
  | { readonly kind: 'newChat' }
  | { readonly kind: 'item'; readonly uid: string }
  | { readonly kind: 'itemNumber'; readonly number: number }
  | { readonly kind: 'settings'; readonly place?: BotOpenSettingsPlace }
  | { readonly kind: 'connectors'; readonly entryKey?: string }
  | { readonly kind: 'people' }

export type BotOpenTargetKind = BotOpenTarget['kind']

/** Cross-window request to open a surface of a bot in the window owning its home. */
export type BotOpenRequest = {
  readonly hostId: ExecutionHostId
  readonly homeWorkspaceKey: string
  readonly botId: string
  readonly target: BotOpenTarget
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
    case 'newChat':
      return { kind: 'newChat' }
    case 'item':
      return isNonEmptyString(raw.uid) ? { kind: 'item', uid: raw.uid } : null
    case 'itemNumber':
      return typeof raw.number === 'number' && Number.isSafeInteger(raw.number) && raw.number > 0
        ? { kind: 'itemNumber', number: raw.number }
        : null
    case 'settings': {
      // The retired Agent and model page opens the root.
      if (raw.place === undefined || raw.place === 'agent') {
        return { kind: 'settings' }
      }
      return isBotOpenSettingsPlace(raw.place) ? { kind: 'settings', place: raw.place } : null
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
  return target
    ? { hostId, homeWorkspaceKey: raw.homeWorkspaceKey, botId: raw.botId, target }
    : null
}
