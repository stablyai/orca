import { expect, it } from 'vitest'
import { choiceSections } from './native-chat-choice-sections'

it('keeps listing order within a provider and starts a section where a new one begins', () => {
  const rows = [
    { value: 'a/1', group: 'a' },
    { value: 'a/2', group: 'a' },
    { value: 'b/1', group: 'b' }
  ]
  expect(choiceSections(rows)).toEqual([
    { heading: 'a', choices: [rows[0], rows[1]] },
    { heading: 'b', choices: [rows[2]] }
  ])
})

it('leaves one provider’s list headingless, so only a real ambiguity is called out', () => {
  const rows = [
    { value: 'a/1', group: 'a' },
    { value: 'a/2', group: 'a' }
  ]
  expect(choiceSections(rows)).toEqual([{ choices: rows }])
  const ungrouped: { value: string; group?: string }[] = [{ value: 'gpt-5' }]
  expect(choiceSections(ungrouped)).toEqual([{ choices: ungrouped }])
})
