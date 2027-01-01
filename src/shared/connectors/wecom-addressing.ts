// Canonical WeCom addressing and externalId grammar shared by transport, router, bridge and outbox.

export const wecomReplyAccount = (botWid: string): string => `wecom:${botWid}`

export type WeComConversationTarget = {
  botWid: string
  chatId: string
  kind: 'dm' | 'group'
}

const SEP = '|'

/** `|` never appears in encodeURIComponent output, so the pair is unambiguous. */
export function wecomConversationExternalId(target: WeComConversationTarget): string {
  return `${target.kind}:${encodeURIComponent(target.botWid)}${SEP}${encodeURIComponent(target.chatId)}`
}

export function parseWeComConversationExternalId(
  externalId: string
): WeComConversationTarget | null {
  const colon = externalId.indexOf(':')
  if (colon <= 0) {
    return null
  }
  const prefix = externalId.slice(0, colon)
  if (prefix !== 'dm' && prefix !== 'group') {
    return null
  }
  const rest = externalId.slice(colon + 1)
  const sep = rest.indexOf(SEP)
  if (sep <= 0 || sep === rest.length - 1) {
    return null
  }
  try {
    const botWid = decodeURIComponent(rest.slice(0, sep))
    const chatId = decodeURIComponent(rest.slice(sep + 1))
    return botWid && chatId ? { botWid, chatId, kind: prefix } : null
  } catch {
    return null
  }
}

/** ref for `orca wecom post` / file lines: `wecom:<botWid>:dm:<chatId>` or `wecom:<botWid>:group:<chatId>`. */
export function wecomPlaceRef(target: WeComConversationTarget): string {
  return `wecom:${encodeURIComponent(target.botWid)}:${target.kind}:${encodeURIComponent(target.chatId)}`
}

export function parseWeComPlaceRef(
  ref: string
): (WeComConversationTarget & { messageId?: string }) | null {
  if (!ref.startsWith('wecom:')) {
    return null
  }
  const parts = ref.slice('wecom:'.length).split(':')
  if (parts.length < 3 || parts.length > 4) {
    return null
  }
  const kind = parts[1]
  if (kind !== 'dm' && kind !== 'group') {
    return null
  }
  try {
    const botWid = decodeURIComponent(parts[0]!)
    const chatId = decodeURIComponent(parts[2]!)
    return botWid && chatId
      ? { botWid, chatId, kind, ...(parts[3] ? { messageId: parts[3] } : {}) }
      : null
  } catch {
    return null
  }
}
