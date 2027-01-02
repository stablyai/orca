/** A token made on the client to replace a pairing link's; the shape hosts accept is in ticket-exchange-contract. */
export function createExchangeDeviceToken(): string {
  const bytes = new Uint8Array(24)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
