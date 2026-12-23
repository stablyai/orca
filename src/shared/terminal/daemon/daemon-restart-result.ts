export type DaemonRestartResult =
  | { success: true }
  | { success: false; reason: 'confirmation-required'; adoptedNonce: string }
  | { success: false; reason: 'relay-failed'; relayNonce: string }
  | { success: false; reason: 'stale' | 'failed' }
