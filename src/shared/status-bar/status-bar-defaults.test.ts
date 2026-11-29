import { expect, it } from 'vitest'
import { applyDefaultOnStatusBarItems } from './status-bar-defaults'

it('restores Antigravity once after the removal release and preserves a later user removal', () => {
  const affectedProfile = applyDefaultOnStatusBarItems({
    statusBarItems: ['claude', 'codex']
  })

  expect(affectedProfile.items).toContain('antigravity')
  expect(affectedProfile.flags._antigravityStatusBarUsageRestored).toBe(true)
  expect(affectedProfile.needsSave).toBe(true)

  const userRemoved = applyDefaultOnStatusBarItems({
    statusBarItems: ['claude', 'codex'],
    _antigravityStatusBarUsageRestored: true
  })

  expect(userRemoved.items).not.toContain('antigravity')
})
