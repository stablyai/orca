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

  it('refuses to send the key over plain http to another machine', () => {
    for (const baseUrl of [
      'http://api.grok.com',
      'http://192.168.1.5:8080',
      'http://127.0.0.1.example'
    ]) {
      expect(() => grokTranscriptionUrl(baseUrl)).toThrow('The base URL must start with https://')
    }
  })
})

describe('isSameGrokSpeechEndpoint', () => {
  it('never matches another host or an invalid base URL', () => {
    expect(isSameGrokSpeechEndpoint('https://api.grok.com', 'https://api.grok.com/v1')).toBe(true)
    expect(isSameGrokSpeechEndpoint('https://api.grok.com', 'https://api.grok.example')).toBe(false)
    expect(isSameGrokSpeechEndpoint('', '')).toBe(false)
  })
})
