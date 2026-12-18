import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT,
  createStructuredChatNamingPromptWindow,
  firstStructuredAgentSessionPrompt,
  joinStructuredChatNamingPrompts,
  structuredAgentSessionUserPrompts
} from './structured-agent-session-first-prompt'

const userMessage = (itemId: string, text: string): AgentJournalRenderItem => ({
  itemId,
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
})

describe('structuredAgentSessionUserPrompts', () => {
  it('keeps every qualifying user turn and still returns only the first for auto-name', () => {
    const items = [
      userMessage('a', 'Fix the login timeout'),
      userMessage('b', 'Then add retry on 429'),
      {
        ...userMessage('c', '/compact'),
        body: {
          kind: 'message' as const,
          role: 'user' as const,
          blocks: [{ type: 'text' as const, text: '/compact' }],
          command: { name: 'compact' }
        }
      }
    ]
    expect(firstStructuredAgentSessionPrompt(items)).toBe('Fix the login timeout')
    expect(structuredAgentSessionUserPrompts(items)).toEqual([
      'Fix the login timeout',
      'Then add retry on 429'
    ])
  })

  it('preserves an 8000-character manual turn while capping automatic first prompt at 4000', () => {
    const tailMarker = 'FINAL-REQUEST-AT-END'
    const longText = `${'x'.repeat(8000 - tailMarker.length)}${tailMarker}`
    const items = [userMessage('long', longText)]
    const auto = firstStructuredAgentSessionPrompt(items)
    const manual = structuredAgentSessionUserPrompts(items)
    expect(auto.length).toBe(4000)
    expect(auto.includes(tailMarker)).toBe(false)
    expect(manual).toEqual([longText])
  })

  it('preserves both head and tail when a single manual turn exceeds 12000 characters', () => {
    const headMarker = 'START-OF-LONG-TURN-'
    const tailMarker = '-FINAL-1000-REQUEST'
    const oversized = `${headMarker}${'x'.repeat(13_000 - headMarker.length - tailMarker.length)}${tailMarker}`
    const [manual] = structuredAgentSessionUserPrompts([userMessage('oversized', oversized)])
    expect(manual).toBeDefined()
    expect(manual!.startsWith(headMarker)).toBe(true)
    expect(manual!.endsWith(tailMarker)).toBe(true)
    expect(manual!.includes('\n…\n')).toBe(true)
    expect(manual!.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
  })
})

describe('joinStructuredChatNamingPrompts', () => {
  it('leaves a single turn unnumbered', () => {
    expect(joinStructuredChatNamingPrompts(['Fix the login timeout'])).toBe('Fix the login timeout')
  })

  it('numbers later turns so a regenerate title can use them', () => {
    expect(
      joinStructuredChatNamingPrompts(['Fix the login timeout', 'Then add retry on 429'])
    ).toBe('1. Fix the login timeout\n2. Then add retry on 429')
  })

  it('keeps the first and last turns when the joined text is longer than the regenerate budget', () => {
    const middle = 'm'.repeat(13_000)
    const joined = joinStructuredChatNamingPrompts(['head-turn', middle, 'tail-turn'])
    expect(joined.startsWith('1. head-turn')).toBe(true)
    expect(joined.endsWith('3. tail-turn')).toBe(true)
    expect(joined.includes('\n…\n')).toBe(true)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
  })
})

describe('createStructuredChatNamingPromptWindow', () => {
  it('keeps the opening turn and the latest turn after the joined budget is full', () => {
    const window = createStructuredChatNamingPromptWindow()
    const text = (index: number) => `t${index}-${'x'.repeat(40)}`
    for (let index = 0; index < 2000; index++) {
      window.add(text(index))
    }
    const prompts = window.prompts()
    const joined = joinStructuredChatNamingPrompts(prompts)
    expect(prompts[0]).toBe(text(0))
    expect(prompts.at(-1)).toBe(text(1999))
    expect(prompts.includes(text(1000))).toBe(false)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
  })

  it('retains a bounded prefix of a 4000-character opening prompt when subsequent 4000-character prompts overflow', () => {
    const window = createStructuredChatNamingPromptWindow()
    const first = `OPENING-MARKER-${'a'.repeat(4000 - 'OPENING-MARKER-'.length)}`
    const second = `SECOND-MARKER-${'b'.repeat(4000 - 'SECOND-MARKER-'.length)}`
    const third = `THIRD-MARKER-${'c'.repeat(4000 - 'THIRD-MARKER-'.length)}`
    window.add(first)
    window.add(second)
    window.add(third)
    const prompts = window.prompts()
    const joined = joinStructuredChatNamingPrompts(prompts)
    expect(prompts[0]?.startsWith('OPENING-MARKER-')).toBe(true)
    expect(prompts.at(-1)).toBe(third)
    expect(joined.includes('OPENING-MARKER-')).toBe(true)
    expect(joined.includes('THIRD-MARKER-')).toBe(true)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
  })

  it('keeps all four 2995-character turns when their numbered joined length fits the budget', () => {
    const window = createStructuredChatNamingPromptWindow()
    const turns = Array.from({ length: 4 }, (_, index) => `T${index}-${'z'.repeat(2992)}`)
    for (const turn of turns) {
      window.add(turn)
    }
    expect(window.prompts()).toEqual(turns)
    expect(joinStructuredChatNamingPrompts(window.prompts()).length).toBe(11_995)
  })

  it('retains a suffix of the evicted tail turn with an omission marker when a long middle turn overflows', () => {
    const window = createStructuredChatNamingPromptWindow()
    const first = `HEAD-${'a'.repeat(95)}`
    const middleTail = 'RECENT-MIDDLE-CONTEXT'
    const middle = `${'m'.repeat(11_900 - middleTail.length)}${middleTail}`
    const last = 'FINAL-SHORT-TURN-20!'
    window.add(first)
    window.add(middle)
    window.add(last)
    const prompts = window.prompts()
    const joined = joinStructuredChatNamingPrompts(prompts)
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toBe(first)
    expect(prompts[1]?.startsWith('…')).toBe(true)
    expect(prompts[1]?.endsWith(middleTail)).toBe(true)
    expect(prompts[2]).toBe(last)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
    expect(joined.length).toBeGreaterThan(10_000)
  })

  it('retains the clipped opening suffix in the rolling tail when a long opening turn overflows with a short follow-up', () => {
    const window = createStructuredChatNamingPromptWindow()
    const headMarker = 'OPENING-HEAD-'
    const endMarker = '-OPENING-END-REQUEST'
    const first = `${headMarker}${'a'.repeat(11_000 - headMarker.length - endMarker.length)}${endMarker}`
    const second = `FOLLOW-UP-${'b'.repeat(2_000 - 'FOLLOW-UP-'.length)}`
    window.add(first)
    window.add(second)
    const prompts = window.prompts()
    const joined = joinStructuredChatNamingPrompts(prompts)
    expect(prompts).toHaveLength(3)
    expect(prompts[0]?.startsWith(headMarker)).toBe(true)
    expect(prompts[1]?.startsWith('…')).toBe(true)
    expect(prompts[1]?.endsWith(endMarker)).toBe(true)
    expect(prompts[2]).toBe(second)
    expect(joined.includes(headMarker)).toBe(true)
    expect(joined.includes(endMarker)).toBe(true)
    expect(joined.includes('FOLLOW-UP-')).toBe(true)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
    expect(joined.length).toBeGreaterThan(10_000)
  })

  it('keeps an 11000-character opening turn and short follow-up unchanged when they fit the budget', () => {
    const window = createStructuredChatNamingPromptWindow()
    const first = `OPENING-${'a'.repeat(11_000 - 'OPENING-'.length)}`
    const second = `SHORT-${'b'.repeat(900 - 'SHORT-'.length)}`
    window.add(first)
    window.add(second)
    expect(window.prompts()).toEqual([first, second])
  })

  it('places the clipped opening suffix before moved turns in chronological order on multi-turn overflow', () => {
    const window = createStructuredChatNamingPromptWindow()
    const endMarker = '-OPENING-TAIL'
    const first = `OPENING-${'a'.repeat(5_000 - 'OPENING-'.length - endMarker.length)}${endMarker}`
    const second = `MIDDLE-${'b'.repeat(5_000 - 'MIDDLE-'.length)}`
    const third = `LATEST-${'c'.repeat(2_000 - 'LATEST-'.length)}`
    window.add(first)
    window.add(second)
    window.add(third)
    const prompts = window.prompts()
    const joined = joinStructuredChatNamingPrompts(prompts)
    expect(prompts).toHaveLength(4)
    expect(prompts[0]?.startsWith('OPENING-')).toBe(true)
    expect(prompts[1]?.startsWith('…')).toBe(true)
    expect(prompts[1]?.endsWith(endMarker)).toBe(true)
    expect(prompts[2]).toBe(second)
    expect(prompts[3]).toBe(third)
    expect(joined.length).toBeLessThanOrEqual(STRUCTURED_CHAT_REGENERATE_NAME_PROMPT_LIMIT)
  })
})
