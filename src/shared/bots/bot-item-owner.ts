// Owning-bot attribution for Orca-authored item mail and passive item notes, distinct from transport senders.
import * as z from 'zod'
import { normalizeAgentSessionConversationName } from '../agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentMessageSource } from '../agent-session/journal/agent-session-message-source'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_ITEM_MAIL_SENDER } from './bot-item-mail-sender'

export const BOT_ITEM_OWNER_ID_MAX_LENGTH = 200

export type BotItemOwner = Readonly<{
  botId: string
  name: string
}>

/** Normalized owning-bot descriptor, or null when either id or display name is empty. */
export function normalizeBotItemOwner(
  botId: string | null | undefined,
  name: unknown
): BotItemOwner | null {
  const id = typeof botId === 'string' ? botId.trim() : ''
  if (!id || id.length > BOT_ITEM_OWNER_ID_MAX_LENGTH) {
    return null
  }
  const normalizedName = normalizeAgentSessionConversationName(name)
  return normalizedName ? { botId: id, name: normalizedName } : null
}

export const botItemOwnerSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().trim().min(1).max(BOT_ITEM_OWNER_ID_MAX_LENGTH),
    name: z.string().transform(normalizeAgentSessionConversationName).pipe(z.string())
  })
)

/** True when a message source carries only Orca's reserved item-mail sender. */
export function isBotItemMailSource(from: AgentMessageSource | undefined): boolean {
  const mail = from?.orchestration
  return (
    mail?.message === 'mail-notice' &&
    Array.isArray(mail.messages) &&
    mail.messages.length > 0 &&
    mail.messages.every((entry) => entry && entry.from === BOT_ITEM_MAIL_SENDER)
  )
}

/** The single owning bot recorded on an Orca-authored item-mail notice, if known. */
export function botItemMailOwner(from: AgentMessageSource | undefined): BotItemOwner | null {
  if (!isBotItemMailSource(from) || from?.orchestration?.message !== 'mail-notice') {
    return null
  }
  return from.orchestration.itemOwner ?? null
}

/** Prefer the live catalog name on the owning host when available; fall back to the saved snapshot name. */
export function resolveBotItemOwnerName(
  owner: BotItemOwner | null | undefined,
  liveBotName?: string | null
): string | null {
  return (
    normalizeAgentSessionConversationName(liveBotName) ??
    normalizeAgentSessionConversationName(owner?.name) ??
    null
  )
}

function parseBotItemsPayload(payload: string | null | undefined): readonly unknown[] | null {
  if (!payload) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('botItems' in parsed)) {
    return null
  }
  return Array.isArray(parsed.botItems) ? parsed.botItems : null
}

/** Single-pass decode of Orca-authored item-mail JSON payload into ownerBotId (if uniform) and deduplicated UIDs. */
export function parseBotItemMailMeta(payload: string | null | undefined): {
  ownerBotId: string | null
  uids: string[]
} {
  const items = parseBotItemsPayload(payload)
  if (!items || items.length === 0) {
    return { ownerBotId: null, uids: [] }
  }
  const uids = new Set<string>()
  let ownerBotId: string | null = null
  let ownerUniform = true
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') {
      ownerUniform = false
      continue
    }
    if ('uid' in entry && typeof entry.uid === 'string' && entry.uid.length > 0) {
      uids.add(entry.uid)
    }
    if (ownerUniform) {
      if (
        'ownerBotId' in entry &&
        typeof entry.ownerBotId === 'string' &&
        entry.ownerBotId.trim().length > 0
      ) {
        const id = entry.ownerBotId.trim()
        if (ownerBotId === null) {
          ownerBotId = id
        } else if (ownerBotId !== id) {
          ownerUniform = false
        }
      } else {
        ownerUniform = false
      }
    }
  }
  return { ownerBotId: ownerUniform ? ownerBotId : null, uids: [...uids] }
}

/** Return a copy of a message body without optional `from.orchestration.itemOwner`, or null if absent. */
export function withoutMailNoticeItemOwner<T extends { from?: AgentMessageSource }>(
  body: T
): T | null {
  const from = body.from
  if (!from || from.orchestration?.message !== 'mail-notice' || !from.orchestration.itemOwner) {
    return null
  }
  const { itemOwner: _omitted, ...orchestration } = from.orchestration
  return { ...body, from: { ...from, orchestration } }
}

/** Deduplicated item UIDs stored in an Orca-authored item-mail JSON payload. */
export function botItemMailPayloadUids(payload: string | null | undefined): string[] {
  return parseBotItemMailMeta(payload).uids
}
