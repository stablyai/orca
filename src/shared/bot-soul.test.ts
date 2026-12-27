import { describe, expect, it } from 'vitest'
import { isStarterSoul, starterSoul } from './bot-soul'

describe('isStarterSoul', () => {
  it('accepts the starter SOUL.md as generated', () => {
    expect(isStarterSoul(starterSoul('Helper'))).toBe(true)
    expect(isStarterSoul('# Helper\n')).toBe(true)
    expect(isStarterSoul('')).toBe(true)
  })

  it('accepts extra blank lines, even with spaces or tabs on them, between heading and starter line', () => {
    expect(isStarterSoul(starterSoul('Helper').replace('\n\n', '\n\n\n'))).toBe(true)
    expect(isStarterSoul(starterSoul('Helper').replace('\n\n', '\n \t\n'))).toBe(true)
    expect(isStarterSoul(starterSoul('Helper').replace('\n\n', '\n\n\n \n\n'))).toBe(true)
    expect(isStarterSoul(starterSoul('Helper').replace('\n\n', '\r\n \r\n'))).toBe(true)
  })

  it('still rejects a real description or a second heading line', () => {
    expect(isStarterSoul(`${starterSoul('Helper')}Summarizes xkcd comics.\n`)).toBe(false)
    expect(
      isStarterSoul(
        '# Helper\n\nDescribe Helper here: what it is for, how it talks, and what it must never do.\n\n# Also\n'
      )
    ).toBe(false)
    expect(isStarterSoul('# Helper\n\nSomeone edited this line.\n')).toBe(false)
  })
})
