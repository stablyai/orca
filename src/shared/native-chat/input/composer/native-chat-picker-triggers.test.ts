// A wrong token here rewrites CJK prose on Enter (`文档/`) or splits a surrogate pair on insert.
import { expect, it } from 'vitest'
import {
  deriveComposerAutocomplete,
  isSkillPickerTriggered
} from './native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from './native-chat-picker-items'
import { applyPickerSuggestion, MID_PROMPT_SLASH_TRIGGER } from './native-chat-picker-triggers'
import { structuredAgentSessionSendBody } from '../../../agent-session/requests/structured-agent-session-send-mutation'

const profile = { skillPrefix: '/', skillSourceOwner: 'claude' } as const
const commands = [
  { name: 'review', description: 'Review the current changes' },
  { name: 'resume', description: 'Resume a saved chat', aliases: ['sessions'] },
  { name: 'permissions', description: 'Choose what the agent is allowed to do' }
]
const sessionSkills = [{ name: 'skill:pkg/name' }, { name: '审查' }]

function tokens(draft: string): string[] | null {
  const menu = deriveComposerAutocomplete(
    draft,
    draft.length,
    commands,
    [],
    profile,
    undefined,
    null,
    sessionSkills
  )
  expect(isSkillPickerTriggered(draft, profile)).toBe(menu.mode === 'slash')
  return menu.mode === 'slash' ? menu.items.map((item) => item.token) : null
}

it('opens after CJK on an ASCII letter or digit, matching name and alias prefixes only', () => {
  expect(tokens('帮我/r')).toEqual(['/review', '/resume'])
  expect(tokens('。/review')).toEqual(['/review'])
  expect(tokens('帮我/ses')).toEqual(['/resume'])
  expect(tokens('帮我/2fa')).toEqual([])
  // Substring, subsequence and description hits would take Enter from prose.
  expect(tokens('翻译成中/en')).toEqual([])
  expect(tokens('支持安卓/iOS')).toEqual([])
  expect(tokens('帮我/skill:pkg/')).toEqual(['/skill:pkg/name'])
  expect(tokens(`帮我/${'a'.repeat(200)}`)).toEqual([])
  expect(tokens(`帮我/skill:${'a'.repeat(194)}`)).toEqual([])
})

it.each([
  '看一下 文档/',
  '帮我/_foo',
  '帮我/-1',
  '帮我/:',
  '检查输入/输出是否正确',
  '翻译成中/en。',
  '帮我/foo/bar',
  `帮我/${'a'.repeat(201)}`,
  `帮我/skill:${'a'.repeat(195)}`
])('keeps %s as prose', (draft) => {
  expect(tokens(draft)).toBeNull()
})

it('still browses and matches loosely after whitespace', () => {
  expect(tokens('帮我 /')).toHaveLength(5)
  expect(tokens('帮我 /en')).toContain('/review')
  expect(tokens('帮我 /审查')).toEqual(['/审查'])
})

it('replaces only the token, keeping surrogate pairs and the prose after the caret', () => {
  const review = {
    kind: 'command',
    id: 'command:review',
    name: 'review',
    token: '/review',
    skillCollision: false
  } as const
  expect(applyPickerSuggestion('𠮷/rev', 6, review)).toMatchObject({
    draft: '𠮷/review ',
    caret: 10
  })
  expect(applyPickerSuggestion('助けて/rev確認', 7, review)).toMatchObject({
    draft: '助けて/review 確認',
    caret: 11
  })
})

it('preserves trigger flags, unspaced skill insertion, and dollar-only chat send', () => {
  const skill: NativeChatPickerItem = {
    kind: 'skill',
    id: 'skill:review',
    name: 'review',
    token: '/review',
    description: null,
    sources: []
  }
  const ref = { name: 'review', path: '/skills/review/SKILL.md' }
  expect(MID_PROMPT_SLASH_TRIGGER.flags).toBe('u')
  expect(applyPickerSuggestion('帮我/rev', 6, skill)).toMatchObject({
    draft: '帮我/review ',
    caret: 10
  })
  expect(structuredAgentSessionSendBody('帮我/review', [], [ref]).skills).toBeUndefined()
  expect(structuredAgentSessionSendBody('帮我$review', [], [ref]).skills).toEqual([ref])
})
