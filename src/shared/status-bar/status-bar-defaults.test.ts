import { describe, expect, it } from 'vitest'
import { DEFAULT_ON_STATUS_BAR_FLAGS, applyDefaultOnStatusBarItems } from './status-bar-defaults'

// The default-on flags settle once, so needsSave below only reflects the CodeBuddy restore branch.
const settled = { ...DEFAULT_ON_STATUS_BAR_FLAGS, _codebuddyStatusBarWasVisible: true }

describe('applyDefaultOnStatusBarItems', () => {
  it('restores CodeBuddy when the rollback marker says it was visible', () => {
    const applied = applyDefaultOnStatusBarItems({
      ...settled,
      statusBarItems: ['claude', 'codex']
    })
    expect(applied.items).toEqual(['claude', 'codex', 'codebuddy'])
    expect(applied.needsSave).toBe(true)
  })

  it('keeps a recorded explicit hide across a stale rollback marker', () => {
    // Old-host era: their write-back filters CodeBuddy out but preserves both unknown markers,
    // so the upgraded profile shows marker=true beside a hide the rollback must not undo.
    const applied = applyDefaultOnStatusBarItems({
      ...settled,
      statusBarItems: ['claude', 'codex'],
      _codebuddyStatusBarHidden: true
    })
    expect(applied.items).toEqual(['claude', 'codex'])
    expect(applied.needsSave).toBe(false)
  })

  it('restores again once a later show cleared the recorded hide', () => {
    const applied = applyDefaultOnStatusBarItems({
      ...settled,
      statusBarItems: ['claude', 'codex'],
      _codebuddyStatusBarHidden: false
    })
    expect(applied.items).toEqual(['claude', 'codex', 'codebuddy'])
    expect(applied.needsSave).toBe(true)
  })
})
