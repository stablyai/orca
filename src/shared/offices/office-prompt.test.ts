import { describe, expect, it } from 'vitest'
import { MAX_OFFICE_PROMPT_EARLIER_TURNS, officeBotPrompt } from './office-prompt'

const base = {
  officeName: 'Courses',
  mode: 'discuss' as const,
  memberLabels: [{ agent: 'claude' as const, label: 'Claude' }],
  taskGroupName: null
}

describe('officeBotPrompt', () => {
  it('carries the earlier exchange, so a follow-up can refer to it', () => {
    const prompt = officeBotPrompt({
      ...base,
      text: 'Use the second option.',
      earlier: [{ text: 'How should we split the parser work?', reply: '1. By file 2. By stage' }]
    })

    expect(prompt).toContain('User: How should we split the parser work?')
    expect(prompt).toContain('Orca Bot: 1. By file 2. By stage')
    expect(prompt.indexOf('Orca Bot: 1. By file')).toBeLessThan(
      prompt.indexOf('Use the second option.')
    )
  })

  it('keeps only the most recent turns', () => {
    const earlier = Array.from({ length: MAX_OFFICE_PROMPT_EARLIER_TURNS + 2 }, (_, index) => ({
      text: `message ${index}`,
      reply: ''
    }))
    const prompt = officeBotPrompt({ ...base, text: 'next', earlier })

    expect(prompt).not.toContain('User: message 0')
    expect(prompt).not.toContain('User: message 1\n')
    expect(prompt).toContain(`User: message ${MAX_OFFICE_PROMPT_EARLIER_TURNS + 1}`)
  })

  it('sends a first message on its own', () => {
    expect(officeBotPrompt({ ...base, text: 'Plan the release.' })).not.toContain('Earlier')
  })
})
