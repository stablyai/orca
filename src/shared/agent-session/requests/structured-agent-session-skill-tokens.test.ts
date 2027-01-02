import { expect, it } from 'vitest'
import { codexPickedSkillText, pickedSkillsInText } from './structured-agent-session-send-mutation'

it('keeps a picked slash skill separate from a path with the same first segment', () => {
  const skill = { name: 'review', path: '/skills/review/SKILL.md' }
  const draft = '/review inspect /review/notes.md'
  expect(codexPickedSkillText(draft, [skill])).toBe('$review inspect /review/notes.md')
  expect(pickedSkillsInText('/review/notes.md', [skill], ['$', '/'])).toEqual([])
  expect(pickedSkillsInText('$review/notes.md', [skill], ['$', '/'])).toEqual([skill])
})
