import { expect, it } from 'vitest'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'

it('offers OpenCode skills only for the first slash token', () => {
  function rows(agent: 'opencode' | 'opencode2' | 'claude', draft: string, caret = draft.length) {
    const menu = deriveComposerAutocomplete(
      draft,
      caret,
      [{ name: 'run' }, { name: 'ru', kindUnspecified: true }],
      [],
      getNativeChatAgentProfile(agent),
      undefined,
      null,
      [{ name: 'ru' }, { name: 'en' }]
    )
    return menu.mode === 'slash' ? menu.items.map(({ kind, token }) => `${kind} ${token}`) : menu
  }

  expect(rows('opencode2', '/ru /en', 3)).toEqual(['command /run', 'skill /ru'])
  expect(rows('opencode2', '/ru /en')).toEqual({ mode: 'none' })
  expect(rows('opencode', 'text /ru more', 8)).toEqual(['command /run'])
  expect(rows('opencode2', 'text /ru')).toEqual(['command /run'])
  expect(rows('claude', 'text /ru')).toEqual(['command /run', 'skill /ru'])
})
