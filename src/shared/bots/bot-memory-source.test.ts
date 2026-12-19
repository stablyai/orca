import { describe, expect, it } from 'vitest'
import { botMemorySourceLabel, cleanBotMemoryLabel, type BotMemorySources } from './bot-memory-source'

const LIMIT = 200
const words = (count: number): string =>
  Array.from({ length: count }, (_, index) => `word${index}`).join(' ')

describe('botMemorySourceLabel', () => {
  it('is null when no outside source spoke (owner only, or no rows)', () => {
    expect(botMemorySourceLabel([])).toBeNull()
    expect(botMemorySourceLabel([{ places: [], urls: [] }])).toBeNull()
  })

  it('labels a single place with its people and no count', () => {
    const sources: BotMemorySources = {
      places: [{ place: 'Slack', people: ['Dana', 'Bob'] }],
      urls: []
    }
    expect(botMemorySourceLabel([sources])).toBe('Slack, Dana + Bob')
  })

  it('compacts several places to the primary place plus +N', () => {
    const sources: BotMemorySources = {
      places: [
        { place: 'Slack', people: ['Dana'] },
        { place: 'another agent', people: [] },
        { place: 'Automation nightly', people: [] },
        { place: 'Automation weekly', people: [] }
      ],
      urls: []
    }
    expect(botMemorySourceLabel([sources])).toBe('Slack, Dana +3')
  })

  it('merges places across windows before compacting', () => {
    const first: BotMemorySources = { places: [{ place: 'Slack', people: ['Dana'] }], urls: [] }
    const second: BotMemorySources = {
      places: [
        { place: 'Slack', people: ['Bob'] },
        { place: 'Linear', people: [] }
      ],
      urls: []
    }
    expect(botMemorySourceLabel([first, second])).toBe('Slack, Dana + Bob +1')
  })

  it('keeps the +N count when the primary label is clipped, and never exceeds the limit', () => {
    const sources: BotMemorySources = {
      places: [{ place: words(60), people: [] }, { place: 'Linear', people: [] }],
      urls: []
    }
    const label = botMemorySourceLabel([sources])!
    expect(label.endsWith(' +1')).toBe(true)
    expect(label.length).toBeLessThanOrEqual(LIMIT)
  })

  it('clips a long primary label at a word boundary, not mid-word', () => {
    const place = words(60)
    const label = botMemorySourceLabel([{ places: [{ place, people: [] }], urls: [] }])!
    expect(label.endsWith('\u2026')).toBe(true)
    expect(label.length).toBeLessThanOrEqual(LIMIT)
    const body = label.slice(0, -1)
    expect(place.startsWith(body)).toBe(true)
    expect(place[body.length]).toBe(' ')
  })

  it('appends the link when there is exactly one URL and it is within bounds', () => {
    const url = 'https://example.com/thread/1'
    const sources: BotMemorySources = {
      places: [{ place: 'Slack', people: ['Dana'] }, { place: 'Linear', people: [] }],
      urls: [url]
    }
    expect(botMemorySourceLabel([sources])).toBe(`Slack, Dana +1 <${url}>`)
  })

  it('drops a URL longer than the bound and keeps the label', () => {
    const url = `https://example.com/${'a'.repeat(290)}`
    expect(url.length).toBeGreaterThan(300)
    const sources: BotMemorySources = { places: [{ place: 'Slack', people: [] }], urls: [url] }
    expect(botMemorySourceLabel([sources])).toBe('Slack')
  })

  it('omits the link when two URLs are present', () => {
    const sources: BotMemorySources = {
      places: [{ place: 'Slack', people: [] }],
      urls: ['https://example.com/a', 'https://example.com/b']
    }
    expect(botMemorySourceLabel([sources])).toBe('Slack')
  })
})

describe('cleanBotMemoryLabel', () => {
  it('folds separators and keeps short text whole', () => {
    expect(cleanBotMemoryLabel('Slack <x> · Dana')).toBe('Slack x Dana')
  })

  it('cuts at a word boundary within the limit', () => {
    const cleaned = cleanBotMemoryLabel(words(60))
    expect(cleaned.length).toBeLessThanOrEqual(LIMIT)
    expect(cleaned.endsWith('\u2026')).toBe(true)
  })

  it('returns an empty string for empty input', () => {
    expect(cleanBotMemoryLabel('')).toBe('')
  })
})
