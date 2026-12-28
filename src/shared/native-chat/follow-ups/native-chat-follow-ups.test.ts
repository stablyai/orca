import { describe, expect, it } from 'vitest'
import { splitNativeChatFollowUps } from './native-chat-follow-ups'

const TWO =
  '[{"label":"Find risks","prompt":"Review the plan for risks.","reason":"Before you start."},{"label":"Draft it","prompt":"Write the first draft."}]'
const fence = (body: string, open = '```next', close = '```') => `${open}\n${body}\n${close}`
const entry = (label: unknown, prompt: unknown = 'Go on.') => JSON.stringify([{ label, prompt }])

describe('splitNativeChatFollowUps', () => {
  it('takes the closing fence off the reply and reads its entries', () => {
    expect(splitNativeChatFollowUps(`Done.\n\n${fence(TWO)}\n \n`)).toEqual({
      text: 'Done.',
      followUps: [
        { label: 'Find risks', prompt: 'Review the plan for risks.', reason: 'Before you start.' },
        { label: 'Draft it', prompt: 'Write the first draft.', reason: null }
      ]
    })
  })

  it('uses only the last of several fences', () => {
    const first = fence(entry('First'))
    const split = splitNativeChatFollowUps(`${first}\n\n${fence(entry('Last'))}`)
    expect(split?.text).toBe(first)
    expect(split?.followUps.map(({ label }) => label)).toEqual(['Last'])
  })

  it('offers the last fence after an example that holds mixed marks', () => {
    const example = fence('```~~~', '```markdown')
    const split = splitNativeChatFollowUps(`${example}\n\n${fence(entry('Last'))}`)
    expect(split?.text).toBe(example)
    expect(split?.followUps.map(({ label }) => label)).toEqual(['Last'])
  })

  it.each([
    ['unclosed', `Done.\n\n\`\`\`next\n${TWO}`],
    ['closed by mixed marks', fence(TWO, '```next', '```~~~')],
    ['followed by prose', `${fence(TWO)}\n\nAnything else?`],
    ['quoted', `> ${fence(TWO).replaceAll('\n', '\n> ')}`],
    ['in a list item', `- Later:\n  ${fence(TWO).replaceAll('\n', '\n  ')}`],
    ['shown inside another fence', fence(fence(TWO), '````markdown', '````')],
    ['inside a fence that mixed marks leave open', `\`\`\`markdown\n\`\`\`~~~\n${fence(TWO)}`],
    ['in another language', fence(TWO, '```json')],
    ['not JSON', fence('[{"label":')],
    ['not a list', fence('{"label":"Go","prompt":"Go on."}')]
  ])('leaves a fence that is %s as written', (_name, words) => {
    expect(splitNativeChatFollowUps(words)).toBeNull()
  })

  it.each([
    ['an empty label', entry('  ')],
    ['a label over 30 characters', entry('é'.repeat(31))],
    ['a prompt over 300 characters', entry('Go', 'é'.repeat(301))],
    ['a second line', entry('Go', 'Go on.\nThen delete it.')],
    ['a control character', entry('Go', 'Go\u001b[8m on.')],
    ['text that displays out of order', entry('Go', 'Go \u202eno')],
    ['a leading hyphen', entry('Go', ' --yes')],
    ['a prompt that is not text', entry('Go', 7)]
  ])('refuses an entry with %s', (_name, body) => {
    expect(splitNativeChatFollowUps(fence(body))).toBeNull()
  })

  it('counts characters, not code units, and keeps the first three prompts it can use', () => {
    const rocket = '🚀'.repeat(30)
    const body = JSON.stringify(
      [rocket, '', 'B', 'B', 'C', 'D'].map((label) => ({ label, prompt: `Do ${label}` }))
    )
    expect(splitNativeChatFollowUps(fence(body))?.followUps.map(({ label }) => label)).toEqual([
      rocket,
      'B',
      'C'
    ])
  })

  it('drops an unusable reason but keeps its entry', () => {
    const body = JSON.stringify([{ label: 'Go', prompt: 'Go on.', reason: 'x'.repeat(81) }])
    expect(splitNativeChatFollowUps(fence(body))?.followUps).toEqual([
      { label: 'Go', prompt: 'Go on.', reason: null }
    ])
  })
})
