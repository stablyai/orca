import { describe, expect, it } from 'vitest'
import { nextMobilePairingConnectionMode } from './mobile-pairing-connection-mode'

describe('mobile pairing connection mode reconciliation', () => {
  it('keeps an explicit signed-out Relay selection when saving automatic and retains Relay on sign-out', () => {
    // Clicking Orca Relay while signed out writes saved='automatic'; must not snap back to LAN.
    expect(
      nextMobilePairingConnectionMode({
        current: 'automatic',
        previousSaved: undefined,
        saved: 'automatic',
        signedIn: false
      })
    ).toBe('automatic')

    // Session expiry / sign-out while Relay is active must keep Relay selected so Sign in stays visible.
    expect(
      nextMobilePairingConnectionMode({
        current: 'automatic',
        previousSaved: 'automatic',
        saved: 'automatic',
        signedIn: false
      })
    ).toBe('automatic')

    // Explicit switch to LAN still reconciles to local-only, and signing in restores saved Anywhere.
    expect(
      nextMobilePairingConnectionMode({
        current: 'automatic',
        previousSaved: 'automatic',
        saved: 'local-only',
        signedIn: false
      })
    ).toBe('local-only')
    expect(
      nextMobilePairingConnectionMode({
        current: 'local-only',
        previousSaved: 'automatic',
        saved: 'automatic',
        signedIn: true
      })
    ).toBe('automatic')
  })
})
