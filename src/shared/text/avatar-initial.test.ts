import { describe, expect, it } from 'vitest'
import { avatarInitialFor } from './avatar-initial'

describe('avatarInitialFor', () => {
  it('takes the first letter or digit on whole code points', () => {
    expect(avatarInitialFor('🎉 Kai')).toBe('K')
    expect(avatarInitialFor('𠮷野家')).toBe('𠮷')
    expect(avatarInitialFor('  bob')).toBe('b')
  })

  it('returns undefined when there is no letter or digit', () => {
    expect(avatarInitialFor('🎉')).toBeUndefined()
    expect(avatarInitialFor('')).toBeUndefined()
    expect(avatarInitialFor(null)).toBeUndefined()
    expect(avatarInitialFor(undefined)).toBeUndefined()
  })
})
