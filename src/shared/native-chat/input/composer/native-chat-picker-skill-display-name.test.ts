import { describe, expect, it } from 'vitest'
import { buildNativeChatPickerItems } from './native-chat-picker-items'
import type { NativeChatSessionSkill } from '../commands/native-chat-slash-commands'

const sessionSkills: NativeChatSessionSkill[] = [
  { name: 'cartographer', path: '/w/skills/cartographer/SKILL.md', displayName: 'Картограф' }
]

const tokens = (query: string): string[] =>
  buildNativeChatPickerItems([], [], query, '$', sessionSkills).map((item) => item.token)

describe('skill picker display names', () => {
  it('shows the reported display name on the row and still inserts the technical token', () => {
    const [item] = buildNativeChatPickerItems([], [], '', '$', sessionSkills)
    expect(item.kind).toBe('skill')
    expect(item).toMatchObject({ displayName: 'Картограф', token: '$cartographer' })
  })

  it('finds the skill by its display name as well as its technical name', () => {
    expect(tokens('Картограф')).toEqual(['$cartographer'])
    expect(tokens('carto')).toEqual(['$cartographer'])
  })
})
