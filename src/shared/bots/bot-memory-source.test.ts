import { describe, expect, it } from 'vitest'
import { cleanBotMemoryLabel } from './bot-memory-source'

const LIMIT = 200
const words = (count: number): string =>
  Array.from({ length: count }, (_, index) => `word${index}`).join(' ')

describe('cleanBotMemoryLabel', () => {
  it('folds separators and keeps short text whole', () => {
    expect(cleanBotMemoryLabel('Slack <x> \u00b7 Dana')).toBe('Slack x Dana')
  })

  it('returns an empty string for empty input', () => {
    expect(cleanBotMemoryLabel('')).toBe('')
  })

  it('clips a long label within the limit, ending with an ellipsis', () => {
    const cleaned = cleanBotMemoryLabel(words(60))
    expect(cleaned.length).toBeLessThanOrEqual(LIMIT)
    expect(cleaned.endsWith('\u2026')).toBe(true)
  })

  it('cuts at a word boundary, never mid-word', () => {
    const text = words(60)
    const cleaned = cleanBotMemoryLabel(text)
    const body = cleaned.slice(0, -1)
    expect(text.startsWith(body)).toBe(true)
    expect(text[body.length]).toBe(' ')
  })
})
