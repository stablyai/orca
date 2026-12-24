import { describe, expect, it } from 'vitest'
import { findReadAloudVoice, pickOnDeviceVoice } from './read-aloud-voice'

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

describe('pickOnDeviceVoice', () => {
  const voice = (name: string, lang: string, localService: boolean, isDefault = false) => ({
    voiceURI: name,
    name,
    lang,
    localService,
    default: isDefault
  })
  const cloud = voice('Cloud', 'en-US', false, true)
  const german = voice('Anna', 'de-DE', true)
  const english = voice('Samantha', 'en-US', true)

  it('never hands reply text to a network voice', () => {
    expect(pickOnDeviceVoice([cloud], {}, 'en-US')).toBeUndefined()
    expect(pickOnDeviceVoice([], {}, 'en-US')).toBeUndefined()
    expect(pickOnDeviceVoice([cloud, german, english], {}, 'en-GB')?.name).toBe('Samantha')
    expect(
      pickOnDeviceVoice([cloud, german, english], { voiceURI: 'Cloud', voiceName: 'Cloud' }, 'de')
        ?.name
    ).toBe('Anna')
  })

  it('leaves the choice to the system only when every voice is on-device', () => {
    expect(pickOnDeviceVoice([german, english], {}, 'en-US')).toBeNull()
  })
})
