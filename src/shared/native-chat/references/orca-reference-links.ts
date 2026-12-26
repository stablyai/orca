import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../agent-session/identity/orca-session-address-prefix'
import { parseBotDeepLink, type BotDeepLink } from '../../bot-deep-link'

/** What a link inside Orca names. A new kind of link is one more case here and in the pill that draws it. */
export type OrcaReference =
  | { kind: 'agent'; address: string; sessionId: OrcaSessionId | null }
  /** `url`: the link as written, which the deep-link resolver reads again whole. */
  | { kind: 'bot'; botId: string; url: string; conversation?: BotDeepLink['conversation'] }
  | { kind: 'bot-item'; botId: string; number: number }

const DISPATCH_ADDRESS = /^dispatch:ctx_[A-Za-z0-9]{1,64}$/

/** A link destination as the Orca agent, bot or bot item it names; null for anything else. */
export function parseOrcaReference(target: string | null | undefined): OrcaReference | null {
  const value = target?.trim() ?? ''
  if (value.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const sessionId = value.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    return isOrcaSessionId(sessionId) ? { kind: 'agent', address: value, sessionId } : null
  }
  if (DISPATCH_ADDRESS.test(value)) {
    return { kind: 'agent', address: value, sessionId: null }
  }
  const bot = value.startsWith('orca://bot/') ? parseBotDeepLink(value) : null
  if (!bot) {
    return null
  }
  return bot.botItem === undefined
    ? {
        kind: 'bot',
        botId: bot.botId,
        url: value,
        ...(bot.conversation ? { conversation: bot.conversation } : {})
      }
    : { kind: 'bot-item', botId: bot.botId, number: bot.botItem }
}

// Whole tokens only: a longer word, path or address around one is left as text.
const BARE_REFERENCE =
  /(?<![\w:/.@-])(?:orca_session_id:[A-Za-z0-9_-]+|dispatch:ctx_[A-Za-z0-9]+|orca:\/\/bot\/[^\s<>()[\]"'`]+)(?![\w/\\-])/g
const TRAILING_PUNCTUATION = /[.,;:!?*_~]+$/

/** Text split at the references written out in it; null when it holds none. */
export function splitOrcaReferences(text: string): { text: string; reference: boolean }[] | null {
  const parts: { text: string; reference: boolean }[] = []
  let end = 0
  for (const match of text.matchAll(BARE_REFERENCE)) {
    const token = match[0].replace(TRAILING_PUNCTUATION, '')
    if (!parseOrcaReference(token)) {
      continue
    }
    if (match.index > end) {
      parts.push({ text: text.slice(end, match.index), reference: false })
    }
    parts.push({ text: token, reference: true })
    end = match.index + token.length
  }
  if (parts.length === 0) {
    return null
  }
  if (end < text.length) {
    parts.push({ text: text.slice(end), reference: false })
  }
  return parts
}
