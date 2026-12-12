import { describe, expect, it } from 'vitest'
import { botItemAskAdvice, botItemAskAdviceWithout } from './bot-item-ask-advice'

const options = [{ label: 'Merge now' }, { label: 'Wait for Monday' }]

describe('botItemAskAdvice', () => {
  it('reads choices named in the context as the buttons once every question has options', () => {
    const context = 'Two ways: A) merge now, B) wait. Option B is safer (recommended).'
    const ask = {
      context,
      questions: [
        { prompt: 'Merge without the review?', options, recommended: 1 },
        { prompt: 'Tag the release now?', options: [{ label: 'Yes' }, { label: 'No' }] }
      ]
    }
    expect(botItemAskAdvice({ ask })).toBeNull()
    // A question left without options still gets the tip.
    const bare = { context, questions: [{ prompt: 'Merge without the review?', options: [] }] }
    expect(botItemAskAdvice({ ask: bare })?.codes).toContain('prose_choices')
  })

  it('reads a full-width question mark as the question', () => {
    const ask = { questions: [{ prompt: 'レビューなしでマージしますか？', options }] }
    expect(botItemAskAdvice({ ask })).toBeNull()
    expect(botItemAskAdvice({ comment: '要现在合并吗？' })).toBeNull()
    // Ending a link, it is still the question's mark, not the URL's.
    const fused = { questions: [{ prompt: '合并 https://github.com/a/b/pull/1？', options }] }
    expect(botItemAskAdvice({ ask: fused })).toBeNull()
  })

  it('skips hashes in paths written with either separator', () => {
    const advise = (prompt: string) =>
      botItemAskAdvice({ ask: { questions: [{ prompt, options }] } })
    for (const path of [
      './logs/run-3f9a2c7d1e4b.log',
      '.\\logs\\run-3f9a2c7d1e4b.log',
      '..\\out\\3f9a2c7d1e4b\\report.md',
      '~\\run-3f9a2c7d1e4b.log',
      'C:\\bots\\run-3f9a2c7d1e4b.log',
      '\\\\server\\share\\run-3f9a2c7d1e4b.log'
    ]) {
      expect(advise(`Delete ${path} now?`)).toBeNull()
    }
    // Not paths: a bare relative name, and a markdown escape.
    expect(advise('Delete logs/run-3f9a2c7d1e4b.log now?')?.codes).toEqual(['jargon'])
    expect(advise('Ship \\*3f9a2c7d1e4b\\* now?')?.codes).toEqual(['jargon'])
  })
})

describe('botItemAskAdviceWithout', () => {
  const context = Array.from({ length: 8 }, (_, i) => `Line ${i + 1} of the background.`).join('\n')

  it('drops the long-context tip and shows the next one in its place', () => {
    const long = botItemAskAdvice({
      ask: { context, questions: [{ prompt: 'Merge it?', options }] }
    })
    expect(long?.codes).toEqual(['long_context'])
    expect(botItemAskAdviceWithout(long!, 'long_context')).toBeNull()

    const withJargon = botItemAskAdvice({
      ask: { context, questions: [{ prompt: 'Merge 3f9a2c7d1e4b5a6c?', options }] }
    })!
    const kept = botItemAskAdviceWithout(withJargon, 'long_context')
    expect(kept?.codes).toEqual(['jargon'])
    expect(kept?.tip).toContain('hash or ID')
  })
})
