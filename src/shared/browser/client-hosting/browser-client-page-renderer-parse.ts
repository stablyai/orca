import type {
  BrowserClientPageRendererIdentity,
  BrowserClientPageRendererOutcome,
  BrowserClientPageRendererReply,
  BrowserClientPageRendererRequest,
  BrowserClientPageRetiredGuest
} from './browser-client-page-renderer-protocol'

export const BROWSER_CLIENT_PAGE_RENDERER_REQUEST_CHANNEL =
  'browser:clientPageRendererRequest' as const
export const BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL = 'browser:clientPageRendererReply' as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 256
}

function isPartition(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 512
}

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 0xffff_ffff
}

function isWebContentsId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function parseIdentity(value: unknown): BrowserClientPageRendererIdentity | null {
  if (
    !isRecord(value) ||
    !isPartition(value.partition) ||
    !isIdentity(value.browserPageId) ||
    !isGeneration(value.pageHostGeneration)
  ) {
    return null
  }
  return {
    partition: value.partition,
    browserPageId: value.browserPageId,
    pageHostGeneration: value.pageHostGeneration
  }
}

function parseRetiredGuest(value: unknown): BrowserClientPageRetiredGuest | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.status === 'absent') {
    return { status: 'absent' }
  }
  if (value.status === 'unknown') {
    return { status: 'unknown' }
  }
  if (value.status === 'retiring' && isWebContentsId(value.webContentsId)) {
    return { status: 'retiring', webContentsId: value.webContentsId }
  }
  return null
}

/** Validates BrowserClientPageRendererRequest without pulling Zod into the Electron preload bundle. */
export function parseBrowserClientPageRendererRequest(
  value: unknown
): BrowserClientPageRendererRequest | null {
  if (!isRecord(value) || !isIdentity(value.requestId)) {
    return null
  }
  const page = parseIdentity(value.page)
  if (!page) {
    return null
  }
  if (value.type === 'mountPage' || value.type === 'retirePage') {
    return { type: value.type, requestId: value.requestId, page }
  }
  if (value.type === 'rekeyPage') {
    const nextPage = parseIdentity(value.nextPage)
    return nextPage ? { type: 'rekeyPage', requestId: value.requestId, page, nextPage } : null
  }
  return null
}

/** Validates BrowserClientPageRendererOutcome without pulling Zod into the Electron preload bundle. */
export function parseBrowserClientPageRendererOutcome(
  value: unknown
): BrowserClientPageRendererOutcome | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.type === 'mounted') {
    return isWebContentsId(value.webContentsId)
      ? { type: 'mounted', webContentsId: value.webContentsId }
      : null
  }
  if (value.type === 'retired') {
    if (value.guest === undefined) {
      return { type: 'retired' }
    }
    const guest = parseRetiredGuest(value.guest)
    return guest ? { type: 'retired', guest } : null
  }
  if (value.type === 'rekeyed') {
    return { type: 'rekeyed' }
  }
  if (value.type === 'failed') {
    return isIdentity(value.errorCode) ? { type: 'failed', errorCode: value.errorCode } : null
  }
  return null
}

/** Validates BrowserClientPageRendererReply without pulling Zod into the Electron preload bundle. */
export function parseBrowserClientPageRendererReply(
  value: unknown
): BrowserClientPageRendererReply | null {
  if (!isRecord(value) || !isIdentity(value.requestId)) {
    return null
  }
  const page = parseIdentity(value.page)
  if (!page) {
    return null
  }
  if (value.type === 'mounted') {
    return isWebContentsId(value.webContentsId)
      ? { type: 'mounted', requestId: value.requestId, page, webContentsId: value.webContentsId }
      : null
  }
  if (value.type === 'retired') {
    if (value.guest === undefined) {
      return { type: 'retired', requestId: value.requestId, page }
    }
    const guest = parseRetiredGuest(value.guest)
    return guest ? { type: 'retired', requestId: value.requestId, page, guest } : null
  }
  if (value.type === 'rekeyed') {
    const nextPage = parseIdentity(value.nextPage)
    return nextPage ? { type: 'rekeyed', requestId: value.requestId, page, nextPage } : null
  }
  if (value.type === 'failed') {
    if (
      (value.operation === 'mountPage' ||
        value.operation === 'retirePage' ||
        value.operation === 'rekeyPage') &&
      isIdentity(value.errorCode)
    ) {
      return {
        type: 'failed',
        requestId: value.requestId,
        page,
        operation: value.operation,
        errorCode: value.errorCode
      }
    }
  }
  return null
}
