export const QUIBO_URL_SCHEME = 'quibo'
export const QUIBO_URL_PROTOCOL = 'quibo:'
const LEGACY_ORCA_PROTOCOL = 'orca:'

/** Accepts both Quibo's own quibo:// scheme and legacy orca:// links for compatibility. */
export function isQuiboOrOrcaProtocol(protocol: string): boolean {
  const lower = protocol.toLowerCase()
  return lower === QUIBO_URL_PROTOCOL || lower === LEGACY_ORCA_PROTOCOL
}

export function isQuiboOrOrcaUrl(input: string): boolean {
  const lower = input.toLowerCase()
  return lower.startsWith('quibo://') || lower.startsWith('orca://')
}

export function isQuiboOrOrcaPairUrl(input: string): boolean {
  const lower = input.toLowerCase()
  return lower.startsWith('quibo://pair') || lower.startsWith('orca://pair')
}
