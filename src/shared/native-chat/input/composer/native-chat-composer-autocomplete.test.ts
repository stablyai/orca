import { describe, expect, it } from 'vitest'
import {
  applyMentionSuggestion,
  deriveComposerAutocomplete
} from './native-chat-composer-autocomplete'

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
