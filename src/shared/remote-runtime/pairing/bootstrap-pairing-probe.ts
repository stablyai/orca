/** Where a bootstrap link stands, as the desktop reports it while it waits for the new server. */
export type BootstrapPairingProbe =
  | { state: 'ready' }
  | { state: 'waiting'; reason: 'unreachable' | 'not-offered' }
  | { state: 'invalid'; reason: 'expired' | 'proof-mismatch' | 'not-a-bootstrap-link' }
