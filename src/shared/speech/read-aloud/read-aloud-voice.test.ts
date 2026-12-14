import { describe, expect, it } from 'vitest'
import { clampReadAloudRate, findReadAloudVoice } from './read-aloud-voice'

const voices = [
  { voiceURI: 'com.apple.voice.Samantha', name: 'Samantha' },
  { voiceURI: 'com.apple.voice.Daniel', name: 'Daniel' }
]

describe('findReadAloudVoice', () => {
  it('uses the system default when no voice is saved', () => {
    expect(findReadAloudVoice(voices, null, null)).toBeNull()
  })

  it('matches by voiceURI, then by name', () => {
    expect(findReadAloudVoice(voices, 'com.apple.voice.Daniel', 'Daniel')?.name).toBe('Daniel')
    expect(findReadAloudVoice(voices, 'regenerated-uri', 'Samantha')?.name).toBe('Samantha')
  })

  it('returns null when the saved voice is no longer installed', () => {
    expect(findReadAloudVoice(voices, 'gone', 'Gone')).toBeNull()
  })
})

describe('clampReadAloudRate', () => {
  it('defaults and clamps to the supported range', () => {
    expect(clampReadAloudRate(undefined)).toBe(1)
    expect(clampReadAloudRate(Number.NaN)).toBe(1)
    expect(clampReadAloudRate(9)).toBe(2)
    expect(clampReadAloudRate(0.1)).toBe(0.5)
    expect(clampReadAloudRate(1.26)).toBeCloseTo(1.3)
  })
})
