import { expect, it } from 'vitest'
import { sessionReportedSkills } from '../commands/native-chat-slash-commands'
import {
  buildNativeChatPickerItems,
  preferredNativeChatPickerIndex
} from './native-chat-picker-items'

it('shows a skill row that can’t be picked with its reason, below the rows that can', () => {
  const sessionSkills = sessionReportedSkills([
    {
      name: 'team-skills:',
      kind: 'skill',
      description: 'Connecting… its skills appear once it’s ready.',
      unavailableReason: 'Connecting… its skills appear once it’s ready.'
    },
    { name: 'team-skills:code-review', kind: 'skill', description: 'Review code.' }
  ])

  const items = buildNativeChatPickerItems([], [], 'team', '/', sessionSkills)

  expect(items).toMatchObject([
    { kind: 'skill', token: '/team-skills:code-review', description: 'Review code.' },
    {
      kind: 'skill',
      token: '/team-skills:',
      description: 'Connecting… its skills appear once it’s ready.',
      unavailableReason: 'Connecting… its skills appear once it’s ready.'
    }
  ])
})

it('never makes a row that can’t be picked the Enter default, even on an exact name', () => {
  const items = buildNativeChatPickerItems(
    [],
    [],
    'team-skills:',
    '/',
    sessionReportedSkills([
      { name: 'team-skills:', kind: 'skill', unavailableReason: 'Connecting…' },
      { name: 'team-skills:code-review', kind: 'skill' }
    ])
  )

  expect(items[preferredNativeChatPickerIndex(items, 'team-skills:')]?.token).toBe(
    '/team-skills:code-review'
  )
})
