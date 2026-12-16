import { expect, it } from 'vitest'
import {
  clearFallbackCooldownAfterSuccess,
  nextFallbackCooldownMarks
} from './account-fallback-cooldowns'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from './host-owned-settings'

const NOW = 1_800_000_000_000
const GUESS = NOW + DEFAULT_ACCOUNT_COOLDOWN_MS

it('keeps a guess mark only while it is the cooldown it guessed, and clears it on a later success', () => {
  const marked = {
    accountCooldowns: { codex: { a: GUESS } },
    accountFallbackCooldowns: nextFallbackCooldownMarks({}, 'codex', { a: GUESS }, 'a', GUESS)
  }
  expect(marked.accountFallbackCooldowns).toEqual({ codex: { a: GUESS } })

  // A turn that succeeded before the limit proves nothing; one after it ends the guess.
  expect(clearFallbackCooldownAfterSuccess(marked, 'codex', 'a', NOW - 1)).toBeNull()
  expect(clearFallbackCooldownAfterSuccess(marked, 'codex', 'a', NOW + 1)).toEqual({
    accountCooldowns: { codex: {} },
    accountFallbackCooldowns: { codex: {} }
  })

  // A provider reset written later for the same account replaces the guess, so success leaves it.
  const real = { ...marked, accountCooldowns: { codex: { a: GUESS + 1 } } }
  expect(clearFallbackCooldownAfterSuccess(real, 'codex', 'a', NOW + 1)).toBeNull()
  expect(nextFallbackCooldownMarks(real, 'codex', { a: GUESS + 1 }, 'a', undefined)).toEqual({
    codex: {}
  })

  // A shorter later guess leaves the longer guessed cooldown standing, and with it its mark.
  expect(nextFallbackCooldownMarks(marked, 'codex', { a: GUESS }, 'a', GUESS - 1)).toEqual({
    codex: { a: GUESS }
  })
})
