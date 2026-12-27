import { describe, expect, it } from 'vitest'
import {
  isSameOpenAiCompatibleEndpoint,
  openAiCompatibleTranscriptionUrl
} from './openai-compatible-endpoint'

describe('isSameOpenAiCompatibleEndpoint', () => {
  const saved = 'https://api.groq.com/openai/v1'

  it('rejects a different endpoint', () => {
    expect(isSameOpenAiCompatibleEndpoint(saved, 'https://api.mistral.ai/v1')).toBe(false)
  })

  it('rejects invalid URLs without throwing', () => {
    expect(isSameOpenAiCompatibleEndpoint(saved, 'api.groq.com/openai/v1')).toBe(false)
    expect(isSameOpenAiCompatibleEndpoint('', '')).toBe(false)
  })

  it('ignores a fragment and an empty query marker that fetch does not send', () => {
    expect(openAiCompatibleTranscriptionUrl(`${saved}#fragment`)).toBe(
      `${saved}/audio/transcriptions`
    )
    expect(openAiCompatibleTranscriptionUrl(`${saved}?`)).toBe(`${saved}/audio/transcriptions`)
    expect(isSameOpenAiCompatibleEndpoint(saved, `${saved}#fragment`)).toBe(true)
    expect(isSameOpenAiCompatibleEndpoint(saved, `${saved}?`)).toBe(true)
  })
})
