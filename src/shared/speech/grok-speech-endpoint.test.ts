import { describe, expect, it } from 'vitest'
import { grokTranscriptionUrl, isSameGrokSpeechEndpoint } from './grok-speech-endpoint'

describe('grokTranscriptionUrl', () => {
  it('reaches /v1/stt from the host, its /v1 base or the full URL', () => {
    for (const baseUrl of [
      'https://api.grok.com',
      ' https://api.grok.com/ ',
      'https://api.grok.com/v1',
      'https://api.grok.com/v1/',
      'https://api.grok.com/v1/stt'
    ]) {
      expect(grokTranscriptionUrl(baseUrl)).toBe('https://api.grok.com/v1/stt')
    }
    expect(grokTranscriptionUrl('http://127.0.0.1:8080/xai')).toBe(
      'http://127.0.0.1:8080/xai/v1/stt'
    )
  })
})

describe('isSameGrokSpeechEndpoint', () => {
  it('never matches another host or an invalid base URL', () => {
    expect(isSameGrokSpeechEndpoint('https://api.grok.com', 'https://api.grok.com/v1')).toBe(true)
    expect(isSameGrokSpeechEndpoint('https://api.grok.com', 'https://api.grok.example')).toBe(false)
    expect(isSameGrokSpeechEndpoint('', '')).toBe(false)
  })
})
