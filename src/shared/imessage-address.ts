const emailPrefix = /^(?:iMessage;-;)?(?:mailto:|E:)?/i
const phonePrefix = /^(?:iMessage;-;)?(?:tel:|P:)?/i
const separators = /[ ().\u00a0\u202f\u2010\u2011-]/g

// Messages account logins remain email-only, including in self-chat.
export function canonicalEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.replace(emailPrefix, '')
  return /^[^\s:;@]+@[^\s:;@]+$/.test(value) ? value.toLowerCase() : null
}

export function canonicalPeer(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.trim()
  if (value.includes('@')) {
    return canonicalEmail(value)
  }
  const number = value
    .replace(/[\u200e\u200f\u202a-\u202e\u2060-\u2064]/g, '')
    .trim()
    .replace(phonePrefix, '')
  if (!number.startsWith('+')) {
    return null
  }
  const phone = number.replace(/^(\+\d{1,3})[ \u00a0\u202f]*\(0\)/, '$1').replace(separators, '')
  return /^\+(?:1\d{10}|[2-9]\d{7,14})$/.test(phone) ? phone : null
}

// Foundation checks the live participant immediately before sending.
export function participantPattern(address: string): string {
  if (address.includes('@')) {
    const literal = address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return `${emailPrefix.source.toLowerCase()}${literal}\\z`
  }
  const gap = `${separators.source}*`
  return `${phonePrefix.source.toLowerCase()}\\+${gap}${address.slice(1).split('').join(gap)}${gap}\\z`
}

// Messages preferences are login-wide. Never attribute them to an ambiguous account.
export function receivingAddresses(
  login: string,
  aliases: unknown,
  previous: string[] = []
): string[] {
  if (aliases === undefined) {
    return previous
  }
  if (
    !aliases ||
    typeof aliases !== 'object' ||
    !('allAliases' in aliases) ||
    !('selectedAliases' in aliases)
  ) {
    return []
  }
  const { allAliases, selectedAliases } = aliases
  if (!Array.isArray(allAliases) || !Array.isArray(selectedAliases)) {
    return []
  }
  const known = new Set(allAliases.map(canonicalPeer))
  if (!known.has(login)) {
    return []
  }
  return selectedAliases
    .map(canonicalPeer)
    .filter((address): address is string => address !== null && known.has(address))
}
