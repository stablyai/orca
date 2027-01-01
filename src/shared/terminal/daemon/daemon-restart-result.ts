export type DaemonRestartResult =
  | { success: true; olderServiceKept?: boolean }
  | {
      success: false
      reason: 'confirmation-required'
      adoptedNonce: string
      olderServiceKept?: boolean
    }
  | { success: false; reason: 'relay-failed'; relayNonce: string; olderServiceKept?: boolean }
  | { success: false; reason: 'stale' | 'failed' }
