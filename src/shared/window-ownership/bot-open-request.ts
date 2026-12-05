import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'

export const BOT_OPEN_TARGETS = [
  'chat',
  'newChat',
  'item',
  'settings',
  'connectors',
  'people'
] as const

export type BotOpenTargetKind = (typeof BOT_OPEN_TARGETS)[number]

/** What to open inside a bot's owning window. */
export type BotOpenTarget =
  | { readonly kind: 'chat'; readonly sessionId: string }
  | { readonly kind: 'newChat' }
  | { readonly kind: 'item'; readonly uid: string }
  | { readonly kind: 'settings' }
  | { readonly kind: 'connectors' }
  | { readonly kind: 'people' }

/** Cross-window request to open a surface of a bot in the window owning its home. */
export type BotOpenRequest = {
  readonly hostId: ExecutionHostId
  readonly homeWorkspaceKey: string
  readonly botId: string
  readonly target: BotOpenTarget
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function parseExactHostId(value: unknown): ExecutionHostId | null {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseRoutableExecutionHostId(value)
  return parsed && parsed.id === value ? parsed.id : null
}

export function parseBotOpenTarget(raw: unknown): BotOpenTarget | null {
  if (!isPlainObject(raw)) {
    return null
  }
  switch (raw.kind) {
    case 'chat':
      return isNonEmptyString(raw.sessionId) ? { kind: 'chat', sessionId: raw.sessionId } : null
    case 'newChat':
      return { kind: 'newChat' }
    case 'item':
      return isNonEmptyString(raw.uid) ? { kind: 'item', uid: raw.uid } : null
    case 'settings':
      return { kind: 'settings' }
    case 'connectors':
      return { kind: 'connectors' }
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
