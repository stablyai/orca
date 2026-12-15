import { validateRasterImageDataUri } from '../../file-preview/image-data-uri'
import { decodeBase64Prefix } from '../../file-preview/raster-image-base64-preview'
import { readPngDimensions } from '../../file-preview/raster-image-dimensions'
import type { OpenInApplication } from '../../ui-chrome/ui-chrome-types'

export const OPEN_IN_APPLICATIONS_MAX = 8
export const OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES = 2 * 1024 * 1024
export const OPEN_IN_APP_ICON_MAX_EDGE_PX = 64
export const OPEN_IN_APP_ICON_MAX_DATA_URL_LENGTH = 64 * 1024
export const OPEN_IN_APP_ICON_MAX_STORED_DIMENSION_PX = 256
const PNG_DATA_URL_PATTERN = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/i
const PNG_HEADER_BYTES = 24

export const BUILT_IN_EDITOR_COMMANDS = {
  vscode: 'code',
  cursor: 'cursor',
  zed: 'zed',
  positron: 'positron',
  // Devin Desktop (formerly Windsurf) installs this launcher; `devin` is the Devin CLI agent.
  'devin-desktop': 'devin-desktop',
  // Antigravity IDE's bundled launcher; `agy` is the Antigravity CLI agent.
  'antigravity-ide': 'antigravity-ide'
} as const
export type BuiltInEditorId = keyof typeof BUILT_IN_EDITOR_COMMANDS

export const DEFAULT_OPEN_IN_APPLICATIONS: OpenInApplication[] = [
  { id: 'vscode', label: 'VS Code', command: BUILT_IN_EDITOR_COMMANDS.vscode }
]

type NormalizeOpenInApplicationsOptions = {
  createId?: () => string
  seedDefaults?: boolean
}

function normalizeToken(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function makeFallbackId(index: number): string {
  return `open-in-${index + 1}`
}

/** Accepts only compact PNG base64 data URLs whose header dimensions fit the icon cap. */
export function sanitizeOpenInAppIconDataUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > OPEN_IN_APP_ICON_MAX_DATA_URL_LENGTH) {
    return undefined
  }
  const match = PNG_DATA_URL_PATTERN.exec(trimmed)
  const base64 = match?.[1]
  if (!base64 || base64.length % 4 !== 0) {
    return undefined
  }
  const header = decodeBase64Prefix(base64, PNG_HEADER_BYTES)
  const dimensions = header ? readPngDimensions(header) : null
  if (
    !dimensions ||
    dimensions.width > OPEN_IN_APP_ICON_MAX_STORED_DIMENSION_PX ||
    dimensions.height > OPEN_IN_APP_ICON_MAX_STORED_DIMENSION_PX
  ) {
    return undefined
  }
  return validateRasterImageDataUri(trimmed) ?? undefined
}

export function normalizeOpenInApplications(
  value: unknown,
  options: NormalizeOpenInApplicationsOptions = {}
): OpenInApplication[] {
  if (!Array.isArray(value)) {
    return options.seedDefaults ? [...DEFAULT_OPEN_IN_APPLICATIONS] : []
  }

  const normalized: OpenInApplication[] = []
  const seenIds = new Set<string>()

  for (const [index, row] of value.entries()) {
    if (normalized.length >= OPEN_IN_APPLICATIONS_MAX) {
      break
    }
    if (!row || typeof row !== 'object') {
      continue
    }

    const label = normalizeToken((row as { label?: unknown }).label)
    const command = normalizeToken((row as { command?: unknown }).command)
    if (!label || !command) {
      continue
    }

    let id = normalizeToken((row as { id?: unknown }).id)
    if (!id) {
      id = normalizeToken(options.createId?.())
      if (!id) {
        id = makeFallbackId(index)
      }
    }

    if (seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    const iconDataUrl = sanitizeOpenInAppIconDataUrl(
      'iconDataUrl' in row ? row.iconDataUrl : undefined
    )
    normalized.push({ id, label, command, ...(iconDataUrl ? { iconDataUrl } : {}) })
  }

  return normalized
}
