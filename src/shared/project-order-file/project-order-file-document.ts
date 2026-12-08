import {
  MAX_CANONICAL_PROJECT_ORDER_ENTRIES,
  PROJECT_ORDER_FILE_VERSION,
  normalizeCanonicalProjectOrderKey
} from './canonical-project-order'

export type ProjectOrderDocumentFormat = {
  bom: boolean
  indent: string
  eol: '\r\n' | '\n'
  trailingNewline: boolean
}

export type ParsedProjectOrderDocument = {
  version: number
  projects: string[]
  extraFields: Record<string, unknown>
  format: ProjectOrderDocumentFormat
}

export type ParseProjectOrderDocumentResult =
  | { ok: true; document: ParsedProjectOrderDocument }
  | { ok: false; error: string }

const DEFAULT_FORMAT: ProjectOrderDocumentFormat = {
  bom: false,
  indent: '  ',
  eol: '\n',
  trailingNewline: true
}

function detectFormat(rawText: string): ProjectOrderDocumentFormat {
  const bom = rawText.startsWith('\uFEFF')
  const text = bom ? rawText.slice(1) : rawText
  const eol: '\r\n' | '\n' = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = text.endsWith('\n')
  const indentMatch = /\r?\n([ \t]+)"/.exec(text)
  const indent = indentMatch?.[1] ?? DEFAULT_FORMAT.indent
  return { bom, indent, eol, trailingNewline }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseProjectOrderDocument(rawText: string): ParseProjectOrderDocumentResult {
  const format = detectFormat(rawText)
  const stripped = format.bom ? rawText.slice(1) : rawText
  const trimmed = stripped.trim()
  if (!trimmed) {
    return {
      ok: true,
      document: {
        version: PROJECT_ORDER_FILE_VERSION,
        projects: [],
        extraFields: Object.create(null),
        format: { ...format, trailingNewline: true }
      }
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(stripped)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid JSON'
    }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Project order file root must be a JSON object' }
  }

  if (parsed.projects !== undefined && !Array.isArray(parsed.projects)) {
    return { ok: false, error: '"projects" must be an array of project keys' }
  }

  const version =
    typeof parsed.version === 'number' && Number.isInteger(parsed.version) && parsed.version >= 1
      ? parsed.version
      : PROJECT_ORDER_FILE_VERSION

  const extraFields: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== 'version' && key !== 'projects') {
      Object.defineProperty(extraFields, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }

  const rawProjects = parsed.projects ?? []
  const normalizedProjects: string[] = []
  const seenProjects = new Set<string>()
  for (const item of rawProjects) {
    const key = normalizeCanonicalProjectOrderKey(item)
    if (!key) {
      return { ok: false, error: '"projects" entries must be non-empty project key strings' }
    }
    if (!seenProjects.has(key)) {
      seenProjects.add(key)
      if (normalizedProjects.length >= MAX_CANONICAL_PROJECT_ORDER_ENTRIES) {
        return {
          ok: false,
          error: `Project order file exceeds ${MAX_CANONICAL_PROJECT_ORDER_ENTRIES} entries`
        }
      }
      normalizedProjects.push(key)
    }
  }

  return {
    ok: true,
    document: {
      version,
      projects: normalizedProjects,
      extraFields,
      format
    }
  }
}

export function formatProjectOrderDocument(
  projects: readonly string[],
  existing?: ParsedProjectOrderDocument
): string {
  const format = existing?.format ?? DEFAULT_FORMAT
  const payload: Record<string, unknown> = Object.create(null)
  payload.version = existing?.version ?? PROJECT_ORDER_FILE_VERSION
  payload.projects = [...projects]
  if (existing) {
    for (const [key, value] of Object.entries(existing.extraFields)) {
      Object.defineProperty(payload, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  let serialized = JSON.stringify(payload, null, format.indent)
  if (format.eol === '\r\n') {
    serialized = serialized.replace(/\n/g, '\r\n')
  }
  if (format.trailingNewline) {
    serialized += format.eol
  }
  return format.bom ? `\uFEFF${serialized}` : serialized
}
