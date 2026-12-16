import { describe, expect, it } from 'vitest'
import { applyDefaultOnStatusBarItems } from './status-bar-defaults'

describe('applyDefaultOnStatusBarItems', () => {
  it('adds Keep awake once to a profile saved before it could be hidden, then keeps a later removal', () => {
    const upgraded = applyDefaultOnStatusBarItems({
      statusBarItems: ['claude', 'ssh'],
      _gitBlameStatusBarDefaultAdded: true
    })
    expect(upgraded.items).toContain('keep-awake')
    expect(upgraded.needsSave).toBe(true)

    const removed = applyDefaultOnStatusBarItems({
      ...upgraded.flags,
      statusBarItems: upgraded.items.filter((item) => item !== 'keep-awake')
    })
    expect(removed.items).not.toContain('keep-awake')
    expect(removed.needsSave).toBe(false)
  })
})
