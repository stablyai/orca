import { describe, expect, it } from 'vitest'
import {
  applyMentionSuggestion,
  deriveComposerAutocomplete,
  insertNativeChatPickerTrigger
} from './native-chat-composer-autocomplete'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'

function autocompleteAtEnd(draft: string) {
  return deriveComposerAutocomplete(draft, draft.length, [])
}

describe('mention trigger', () => {
  it.each(['帮我看看@ma', '了解，@ma', '見て@ma', '확인@ma', '𠀀@ma'])(
    'opens after unspaced CJK text in %s',
    (draft) => {
      expect(autocompleteAtEnd(draft)).toMatchObject({ mode: 'mention', query: 'ma' })
    }
  )

  it.each([
    'test@gmail.com',
    'git@github.com:x',
    'react@19',
    'x.com/@u',
    '{@link',
    'npm:@types/node',
    'jsr:@scope/pkg',
    'key:@val'
  ])('stays closed for the word-internal @ in %s', (draft) => {
    expect(autocompleteAtEnd(draft)).toEqual({ mode: 'none' })
  })

  it('keeps a later @ in the same run as part of the file query', () => {
    expect(autocompleteAtEnd('看@assets/图标@2x')).toEqual({
      mode: 'mention',
      query: 'assets/图标@2x',
      triggerKey: '@:1'
    })
  })

  it('reads an unspaced run longer than one scan chunk from its start', () => {
    const run = `@${'a'.repeat(600)}@b`
    expect(autocompleteAtEnd(`x ${run}`)).toMatchObject({ query: run.slice(1) })
    expect(autocompleteAtEnd(`x ${'a'.repeat(600)}@b`)).toEqual({ mode: 'none' })
  })
})

describe('applyMentionSuggestion', () => {
  it.each(['assets/图标@2x', './assets/图标@2x'])('replaces the entire file query %s', (query) => {
    const draft = `看@${query}`
    expect(applyMentionSuggestion(draft, draft.length, 'assets/图标@2x.png').draft).toBe(
      '看 @"assets/图标@2x.png" '
    )
  })

  it('spaces a file picked after CJK text from it', () => {
    const before = '帮我看看@ma'
    expect(applyMentionSuggestion(`${before}的区别`, before.length, 'src/main.ts')).toEqual({
      draft: '帮我看看 @src/main.ts 的区别',
      caret: '帮我看看 @src/main.ts '.length
    })
  })

  it('spaces a member picked after CJK text from it', () => {
    expect(applyMentionSuggestion('请@Al', 4, 'Alice', '@Alice').draft).toBe('请 @Alice ')
  })

  it('leaves a pick after whitespace unchanged', () => {
    expect(applyMentionSuggestion('ask @Al', 7, 'Alice', '@Alice').draft).toBe('ask @Alice ')
  })
})

describe('insertNativeChatPickerTrigger', () => {
  const profile = getNativeChatAgentProfile('claude')

  it.each([
    ['', 0, 0],
    ['fix the bug', 11, 11],
    ['fix the bug', 3, 3],
    ['fix the bug ', 12, 12],
    ['mail a', 6, 6],
    ['fix the bug', 4, 7],
    ['看看', 2, 2],
    ['line\n', 5, 5]
  ])('opens both menus where %j is typed into at [%i, %i)', (draft, start, end) => {
    for (const [trigger, mode] of [
      ['/', 'slash'],
      ['@', 'mention']
    ] as const) {
      const typed = insertNativeChatPickerTrigger(draft, start, end, trigger)
      expect(typed.draft).toBe(`${draft.slice(0, start)}${typed.text}${draft.slice(end)}`)
      expect(typed.caret).toBe(start + typed.text.length)
      expect(deriveComposerAutocomplete(typed.draft, typed.caret, [], [], profile).mode).toBe(mode)
    }
  })

  it('types a bare trigger after whitespace and a spaced one after a word', () => {
    expect(insertNativeChatPickerTrigger('ask ', 4, 4, '@')).toEqual({
      text: '@',
      draft: 'ask @',
      caret: 5
    })
    expect(insertNativeChatPickerTrigger('ask', 3, 3, '/')).toEqual({
      text: ' /',
      draft: 'ask /',
      caret: 5
    })
  })
})
