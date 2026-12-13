const emailPrefix = /^(?:iMessage;-;)?(?:mailto:|E:)?/i
const phonePrefix = /^(?:iMessage;-;)?(?:tel:|P:)?/i
const separators = /[ ().-]/g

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
  const number = value.replace(phonePrefix, '')
  if (!number.startsWith('+')) {
    return null
  }
  const phone = number.replace(separators, '')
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
