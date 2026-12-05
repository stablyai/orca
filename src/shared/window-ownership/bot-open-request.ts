import type { ExecutionHostId } from '../execution-host/execution-host'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { isNonEmptyString, isPlainObject, parseExactHostId } from './window-claim-codec'

/** What to open inside a bot's owning window. */
export type BotOpenTarget =
  | { readonly kind: 'chat'; readonly sessionId: string }
  | { readonly kind: 'newChat' }
  | { readonly kind: 'item'; readonly uid: string }
  | { readonly kind: 'settings' }
  | { readonly kind: 'connectors' }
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
