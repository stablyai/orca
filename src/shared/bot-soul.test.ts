import { describe, expect, it } from 'vitest'
import { isStarterSoul, soulDescription, starterSoul } from './bot-soul'

describe('soulDescription', () => {
  it('skips the starter line when an owner appends a description paragraph', () => {
    const soul = `${starterSoul('Helper')}\nI triage bug reports and update the changelog.\n`
    expect(isStarterSoul(soul)).toBe(false)
    expect(soulDescription(soul)).toBe('I triage bug reports and update the changelog.')
  })

  it('still returns null for an unchanged starter', () => {
    expect(soulDescription(starterSoul('Helper'))).toBeNull()
  })
})
