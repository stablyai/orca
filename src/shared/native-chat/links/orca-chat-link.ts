// The link to one chat, `orca://chat/<session id>`, or to the worker of a dispatch,
// `orca://dispatch/<dispatch id>`, with `?host=&message=`. Any text can carry
// one, so it is read strictly: no escape, fragment or extra path. A key this Orca does not know is
// dropped, so later keys may only refine what is shown; a new target needs a new kind.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../agent-session/identity/orca-session-address'

const MAX_LENGTH = 1024
const CHAT_LINK =
  /^orca:\/\/(?:chat\/([A-Za-z0-9_-]+)|dispatch\/(ctx_[0-9a-f]{12}))(?:\?([!-~]+))?$/
const CHAT_LINK_LIKE = /^\s*orca:\/\/(?:chat|dispatch)(?![\w-])/i
const HOST = /^[A-Za-z0-9_-]{43}$/
const MESSAGE = /^msg_[A-Za-z0-9_-]{1,128}$/

export type OrcaChatLink = {
  /** The orchestration address the owning host answers for. */
  address: string
  /** Fingerprint of the owning host's public key; without it, the host the link is read on. */
  host?: string
  message?: string
}

/** What a chat link names; null for any other text. */
export function parseOrcaChatLink(target: string | null | undefined): OrcaChatLink | null {
  const match = target && target.length <= MAX_LENGTH ? CHAT_LINK.exec(target) : null
  if (!match || target?.includes('#')) {
    return null
  }
  const [, session, dispatch, query] = match
  const address = session
    ? isOrcaSessionId(session) && formatOrcaSessionAddress(session)
    : `dispatch:${dispatch}`
  if (!address) {
    return null
  }
  const values = new Map<string, string[]>()
  for (const pair of query?.split('&') ?? []) {
    const [key = '', ...value] = pair.split('=')
    values.set(key, [...(values.get(key) ?? []), value.join('=')])
  }
  const one = (key: string, form: RegExp): string | undefined => {
    const [value, ...more] = values.get(key) ?? []
    return value !== undefined && more.length === 0 && form.test(value) ? value : undefined
  }
  const host = one('host', HOST)
  // The one key that changes the target: dropping a bad one could open another host's chat.
  if (values.has('host') && !host) {
    return null
  }
  const message = one('message', MESSAGE)
  return {
    address,
    ...(host ? { host } : {}),
    ...(message ? { message } : {})
  }
}

export function isOrcaChatLinkMessageId(value: string | null | undefined): boolean {
  return typeof value === 'string' && MESSAGE.test(value)
}

/** Written as a chat link, well formed or not: a malformed one shows as its words, never a dead link. */
export function isOrcaChatLinkLike(target: string | null | undefined): boolean {
  return CHAT_LINK_LIKE.test(target ?? '')
}
