import { describe, expect, it } from 'vitest'
import { buildNativeChatPickerItems, type NativeChatPickerItem } from './native-chat-picker-items'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'
import { applyPickerSuggestion } from './native-chat-picker-triggers'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import type { NativeChatSessionSkill } from '../commands/native-chat-slash-commands'

const sessionSkills: NativeChatSessionSkill[] = [
  { name: 'cartographer', path: '/w/skills/cartographer/SKILL.md', displayName: 'Картограф' },
  { name: 'my-svn-commit', path: '/w/skills/my-svn-commit/SKILL.md', displayName: '我的提交' }
]
const codexProfile = getNativeChatAgentProfile('codex')

const tokens = (query: string): string[] =>
  buildNativeChatPickerItems([], [], query, '$', sessionSkills).map((item) => item.token)

function autocomplete(draft: string) {
  return deriveComposerAutocomplete(
    draft,
    draft.length,
    [],
    [],
    codexProfile,
    undefined,
    null,
    sessionSkills
  )
}

function itemsForDraft(draft: string): NativeChatPickerItem[] {
  const result = autocomplete(draft)
  expect(result.mode).toBe('slash')
  return result.mode === 'slash' ? result.items : []
}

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

  it.each([
    ['$我的提交', '我的提交', '$my-svn-commit'],
    ['/我的提交', '我的提交', '$my-svn-commit'],
    ['$my-svn-commit', '我的提交', '$my-svn-commit'],
    ['$Картограф', 'Картограф', '$cartographer'],
    ['/Картограф', 'Картограф', '$cartographer']
  ])('finds the skill from the full draft %s', (draft, displayName, token) => {
    const items = itemsForDraft(draft)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ displayName, token })
  })

  it('selects the technical token from each query form', () => {
    for (const draft of ['$我的提交', '/我的提交', '$my-svn-commit']) {
      const items = itemsForDraft(draft)
      expect(items).toHaveLength(1)
      expect(applyPickerSuggestion(draft, draft.length, items[0]!)).toMatchObject({
        draft: '$my-svn-commit ',
        insertedToken: '$my-svn-commit'
      })
    }
  })

  it('falls back to the technical token when the display name has nothing to show', () => {
    const [item] = buildNativeChatPickerItems([], [], '', '$', [
      { name: 'plain', path: '/w/skills/plain/SKILL.md', displayName: ' \u200b \n' }
    ])
    expect(item).not.toHaveProperty('displayName')
  })

  it('prefers an exact technical name over an equal display name', () => {
    const items = buildNativeChatPickerItems([], [], 'review', '$', [
      { name: 'audit', path: '/w/skills/audit/SKILL.md', displayName: 'Review' },
      { name: 'review', path: '/w/skills/review/SKILL.md' }
    ])
    expect(items.map((item) => item.token)).toEqual(['$review', '$audit'])
  })

  it.each([
    ['$我的|提交 now', '$my-svn-commit now'],
    ['$my-svn|-commit请检查', '$my-svn-commit 请检查'],
    ['$我的|请检查', '$my-svn-commit 请检查']
  ])('replaces only the typed name around the caret in %s', (text, draft) => {
    const caret = text.indexOf('|')
    const [item] = itemsForDraft(text.slice(0, caret))
    expect(applyPickerSuggestion(text.replace('|', ''), caret, item!).draft).toBe(draft)
  })
})

describe('matchSkillSigil shell forms', () => {
  it.each(['$HOME', '$HOME目录', '$5', '$(pwd)', '$?'])('keeps %s closed', (draft) => {
    expect(autocomplete(draft)).toEqual({ mode: 'none' })
  })
})
