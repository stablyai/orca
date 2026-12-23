// Display-only Markdown notice appended to a chat without starting a turn, entering model history,
// running hooks, or granting human authority (even when visually rendered with role `user`).

import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../../agent-session/journal/agent-session-journal-types'

export const SILENT_CHAT_NOTICE_PRESENTATION = 'silent-notice'

export const SILENT_CHAT_NOTICE_ROLES = ['user', 'bot', 'note'] as const
export type SilentChatNoticeRole = (typeof SILENT_CHAT_NOTICE_ROLES)[number]

export const SILENT_CHAT_NOTICE_MAX_CHARS = 32_000
export const SILENT_CHAT_NOTICE_ID_MAX_CHARS = 128
export const SILENT_CHAT_NOTICE_LABEL_MAX_CHARS = 64

export type SilentChatNotice = {
  /** Caller-provided idempotency key; repeated appends with the same key and payload dedupe. */
  id: string
  /** Visual role only; never grants human authority or starts a model turn. */
  role: SilentChatNoticeRole
  /** Visible Markdown content rendered in desktop and mobile chat UIs. */
  markdown: string
  /** Optional short provenance label (e.g. "Local automation", "External notice"). */
  label?: string
  /** Host timestamp when first recorded (epoch ms). */
  at: number
}

export type SilentChatNoticeItem = AgentJournalPlainStatusItem & {
  silentNotice: SilentChatNotice
}

export function isSilentChatNoticeRole(value: unknown): value is SilentChatNoticeRole {
  return value === 'user' || value === 'bot' || value === 'note'
}

export function silentChatNoticeClientMessageId(id: string): string {
  return `silent-notice:${id}`
}

export function normalizeSilentChatNoticeLabel(label: string | undefined): string | undefined {
  if (label === undefined) {
    return undefined
  }
  const normalized = label.replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized.slice(0, SILENT_CHAT_NOTICE_LABEL_MAX_CHARS) : undefined
}

export function silentChatNoticeFallbackText(
  notice: Pick<SilentChatNotice, 'markdown' | 'label'>
): string {
  return notice.label ? `[${notice.label}] ${notice.markdown}` : notice.markdown
}

export function silentChatNoticeBody(notice: SilentChatNotice): SilentChatNoticeItem {
  return {
    kind: 'status',
    text: silentChatNoticeFallbackText(notice),
    presentation: SILENT_CHAT_NOTICE_PRESENTATION,
    silentNotice: notice
  }
}

export function silentChatNoticeOf(body: AgentJournalItemBody): SilentChatNotice | null {
  return 'silentNotice' in body ? readSilentChatNotice(body.silentNotice) : null
}

export function readSilentChatNotice(value: unknown): SilentChatNotice | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const raw: Record<string, unknown> = { ...value }
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim().length === 0 ||
    !isSilentChatNoticeRole(raw.role) ||
    typeof raw.markdown !== 'string' ||
    typeof raw.at !== 'number' ||
    !Number.isFinite(raw.at) ||
    (raw.label !== undefined && typeof raw.label !== 'string')
  ) {
    return null
  }
  const label = normalizeSilentChatNoticeLabel(raw.label)
  return {
    id: raw.id,
    role: raw.role,
    markdown: raw.markdown,
    ...(label ? { label } : {}),
    at: raw.at
  }
}

export function silentChatNoticeSamePayload(
  existing: Pick<SilentChatNotice, 'role' | 'markdown' | 'label'>,
  incoming: Pick<SilentChatNotice, 'role' | 'markdown' | 'label'>
): boolean {
  return (
    existing.role === incoming.role &&
    existing.markdown === incoming.markdown &&
    normalizeSilentChatNoticeLabel(existing.label) ===
      normalizeSilentChatNoticeLabel(incoming.label)
  )
}
