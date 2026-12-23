import { ORCA_SESSION_ADDRESS_PREFIX } from '../agent-session/identity/orca-session-address-prefix'

export type TabReferenceKind = 'terminal' | 'chat' | 'editor' | 'browser'

export type ParsedTabReference = {
  /** True when the input uses explicit field labels or known prefixes (vs a bare UUID). */
  readonly hasExplicitPrefix: boolean
  readonly orcaTabId: string | null
  readonly tabKind: TabReferenceKind | null
  readonly orcaSessionId: string | null
  readonly terminalTabId: string | null
  readonly browserPageId: string | null
  readonly filePath: string | null
  /** Populated only when the input is a single bare UUID (may match any tab/session ID). */
  readonly bareUuid: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CHAT_TAB_PREFIXES = ['structured-agent-session-', 'agent-session:'] as const
const BOT_GROUP_MEMBER_PREFIX = 'bot-group-member-'

// Whitelist the 6 real tab-reference keys so spaces, colons, or Windows drive letters inside
// `filePath` are never mistaken for field boundaries.
const FIELD_ANCHOR_RE =
  /(orcaTabId|tabKind|orcaSessionId|terminalTabId|browserPageId|filePath)\s*:/gi

function extractEmbeddedChatSessionId(tabId: string | null): string | null {
  if (!tabId) {
    return null
  }
  const lower = tabId.toLowerCase()
  for (const prefix of CHAT_TAB_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return tabId.slice(prefix.length).trim() || null
    }
  }
  return null
}

function parseTabKind(raw: string | undefined): TabReferenceKind | null {
  const lower = raw?.trim().toLowerCase()
  if (lower === 'terminal' || lower === 'chat' || lower === 'editor' || lower === 'browser') {
    return lower
  }
  return null
}

function stripOrcaSessionPrefix(value: string): string {
  const trimmed = value.trim()
  if (trimmed.toLowerCase().startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    return trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length).trim()
  }
  return trimmed
}

/**
 * Parse a copied Orca tab reference block, explicit session/tab prefix, or bare UUID.
 * Handles multi-line blocks, single-line space-flattened text, and newline-stripped
 * `<input>` paste concatenation (e.g. `...b110tabKind: chatorcaSessionId: ...`).
 */
export function parseTabReferenceQuery(raw: string): ParsedTabReference | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }

  FIELD_ANCHOR_RE.lastIndex = 0
  const matches: { key: string; keyStart: number; valueStart: number }[] = []
  let match: RegExpExecArray | null
  while ((match = FIELD_ANCHOR_RE.exec(trimmed)) !== null) {
    // Require the first anchor at offset 0 so normal prose or file paths never false-positive.
    if (matches.length === 0 && match.index !== 0) {
      break
    }
    matches.push({
      key: match[1].toLowerCase(),
      keyStart: match.index,
      valueStart: match.index + match[0].length
    })
  }

  if (matches.length > 0) {
    const fields = new Map<string, string>()
    for (let i = 0; i < matches.length; i++) {
      const valueEnd = i + 1 < matches.length ? matches[i + 1].keyStart : trimmed.length
      const value = trimmed.slice(matches[i].valueStart, valueEnd).trim()
      if (value && !fields.has(matches[i].key)) {
        fields.set(matches[i].key, value)
      }
    }
    const orcaTabId = fields.get('orcatabid') ?? null
    const tabKind = parseTabKind(fields.get('tabkind'))
    const rawSessionId = fields.get('orcasessionid')
    const orcaSessionId =
      (rawSessionId ? stripOrcaSessionPrefix(rawSessionId) : null) ||
      extractEmbeddedChatSessionId(orcaTabId)
    const terminalTabId = fields.get('terminaltabid') ?? null
    const browserPageId = fields.get('browserpageid') ?? null
    const filePath = fields.get('filepath') ?? null

    if (!orcaTabId && !orcaSessionId && !terminalTabId && !browserPageId && !filePath) {
      return null
    }
    return {
      hasExplicitPrefix: true,
      orcaTabId,
      tabKind,
      orcaSessionId,
      terminalTabId,
      browserPageId,
      filePath,
      bareUuid: null
    }
  }

  const lower = trimmed.toLowerCase()
  if (lower.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const id = trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length).trim()
    if (!id || /\s/.test(id)) {
      return null
    }
    return {
      hasExplicitPrefix: true,
      orcaTabId: null,
      tabKind: 'chat',
      orcaSessionId: id,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    }
  }

  for (const prefix of CHAT_TAB_PREFIXES) {
    if (lower.startsWith(prefix)) {
      const id = trimmed.slice(prefix.length).trim()
      if (!id || /\s/.test(id)) {
        return null
      }
      return {
        hasExplicitPrefix: true,
        orcaTabId: trimmed,
        tabKind: 'chat',
        orcaSessionId: id,
        terminalTabId: null,
        browserPageId: null,
        filePath: null,
        bareUuid: null
      }
    }
  }

  if (lower.startsWith(BOT_GROUP_MEMBER_PREFIX) && !/\s/.test(trimmed)) {
    return {
      hasExplicitPrefix: true,
      orcaTabId: null,
      tabKind: 'chat',
      orcaSessionId: trimmed,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    }
  }

  if (UUID_RE.test(trimmed)) {
    const uuid = trimmed.toLowerCase()
    return {
      hasExplicitPrefix: false,
      orcaTabId: uuid,
      tabKind: null,
      orcaSessionId: uuid,
      terminalTabId: uuid,
      browserPageId: uuid,
      filePath: null,
      bareUuid: uuid
    }
  }

  return null
}

/**
 * When pasting a multi-line tab reference into a single-line `<input>`, normalize line breaks
 * into single spaces so values do not concatenate against the next field key.
 */
export function normalizeMultiLineTabReferencePaste(pasted: string): string | null {
  if (!/[\r\n]/.test(pasted)) {
    return null
  }
  const parsed = parseTabReferenceQuery(pasted)
  if (!parsed?.hasExplicitPrefix) {
    return null
  }
  return pasted.trim().replace(/\s*\r?\n\s*/g, ' ')
}
