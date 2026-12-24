import { parseExactHostId } from '../window-ownership/window-claim-codec'
import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION,
  type MenuBarActivityItem,
  type MenuBarActivityItemStatus,
  type MenuBarActivitySnapshot,
  type MenuBarActivityTarget
} from './menu-bar-activity-types'

const VALID_STATUSES: ReadonlyMap<string, MenuBarActivityItemStatus> = new Map([
  ['needs-you', 'needs-you'],
  ['failed', 'failed'],
  ['done', 'done'],
  ['unread', 'unread'],
  ['working', 'working']
])

const MAX_DISPLAY_TEXT_LENGTH = 160
const MAX_IDENTIFIER_LENGTH = 4096

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeDisplayText(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const clean = raw.replace(/\p{Cc}+/gu, ' ').trim()
  if (!clean) {
    return null
  }
  return clean.length > MAX_DISPLAY_TEXT_LENGTH ? clean.slice(0, MAX_DISPLAY_TEXT_LENGTH) : clean
}

/** Validate a routing/dedup identifier without mutating or truncating it; reject control chars or oversized payloads. */
function parseIdentifier(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_IDENTIFIER_LENGTH) {
    return null
  }
  if (/\p{Cc}/u.test(raw) || raw.trim().length === 0) {
    return null
  }
  return raw
}

function parseTarget(raw: unknown): MenuBarActivityTarget | null {
  if (!isPlainObject(raw)) {
    return null
  }
  if (raw.kind === 'workspace') {
    const worktreeId = parseIdentifier(raw.worktreeId)
    if (!worktreeId) {
      return null
    }
    const executionHostId =
      raw.executionHostId !== undefined ? parseExactHostId(raw.executionHostId) : undefined
    if (raw.executionHostId !== undefined && !executionHostId) {
      return null
    }
    const paneKey = raw.paneKey !== undefined ? parseIdentifier(raw.paneKey) : undefined
    if (raw.paneKey !== undefined && !paneKey) {
      return null
    }
    const isChat = raw.isChat === true ? true : undefined
    return {
      kind: 'workspace',
      worktreeId,
      ...(executionHostId ? { executionHostId } : {}),
      ...(paneKey ? { paneKey } : {}),
      ...(isChat ? { isChat } : {})
    }
  }
  if (raw.kind === 'bot') {
    const botId = parseIdentifier(raw.botId)
    const hostId = parseExactHostId(raw.hostId)
    const homeWorkspaceKey = parseIdentifier(raw.homeWorkspaceKey)
    if (!botId || !hostId || !homeWorkspaceKey) {
      return null
    }
    const sessionId = raw.sessionId !== undefined ? parseIdentifier(raw.sessionId) : undefined
    if (raw.sessionId !== undefined && !sessionId) {
      return null
    }
    return {
      kind: 'bot',
      botId,
      hostId,
      homeWorkspaceKey,
      ...(sessionId ? { sessionId } : {})
    }
  }
  return null
}

function parseItem(raw: unknown): MenuBarActivityItem | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const key = parseIdentifier(raw.key)
  const title = sanitizeDisplayText(raw.title)
  const status = typeof raw.status === 'string' ? (VALID_STATUSES.get(raw.status) ?? null) : null
  const target = parseTarget(raw.target)
  if (!key || !title || !status || !target) {
    return null
  }
  const context =
    raw.context !== undefined ? (sanitizeDisplayText(raw.context) ?? undefined) : undefined
  return {
    key,
    title,
    ...(context ? { context } : {}),
    status,
    target
  }
}

function parseItemList(raw: unknown): MenuBarActivityItem[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: MenuBarActivityItem[] = []
  for (const entry of raw) {
    if (out.length >= MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION) {
      break
    }
    const parsed = parseItem(entry)
    if (parsed) {
      out.push(parsed)
    }
  }
  return out
}

function parseCount(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(fallback, Math.trunc(raw))
    : fallback
}

/** Validate and clamp a renderer-reported menu bar activity snapshot. */
export function parseMenuBarActivitySnapshot(raw: unknown): MenuBarActivitySnapshot {
  if (!isPlainObject(raw)) {
    return EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
  }
  const unread = parseItemList(raw.unread)
  const working = parseItemList(raw.working)
  return {
    unreadTotal: parseCount(raw.unreadTotal, unread.length),
    unread,
    workingTotal: parseCount(raw.workingTotal, working.length),
    working
  }
}
