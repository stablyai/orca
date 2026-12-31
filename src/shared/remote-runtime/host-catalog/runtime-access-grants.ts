export type RuntimeAccessGrant = {
  deviceId: string
  name: string
  createdAt: number
  lastSeenAt: number | null
  /** The link's last sign-in used the older E2EE framing; absent from older hosts. */
  usesLegacyEncryption?: boolean
  // Signed in with the link but never swapped it for its own credential (an older Orca).
  olderPairingMethod?: true
  /** The client that opened the link has its own credential now; the link lets nobody else in. */
  linkUsedUp?: true
}

// \p{Nd}: the date follows the host locale, which may not use ASCII digits.
const DATED_RUNTIME_LINK_NAME = /^Runtime \p{Nd}/u

/** The host names each link "Runtime <date>" until something better is known. */
export function isPlaceholderRuntimeLinkName(name: string): boolean {
  return DATED_RUNTIME_LINK_NAME.test(name)
}
