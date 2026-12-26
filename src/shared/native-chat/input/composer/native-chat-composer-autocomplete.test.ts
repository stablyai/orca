import { expect, it } from 'vitest'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'

it('recognizes only the first slash token as an invocable OpenCode skill', () => {
  function pick(agent: 'opencode' | 'opencode2' | 'claude', draft: string, caret = draft.length) {
    const menu = deriveComposerAutocomplete(
      draft,
      caret,
      [],
      [],
      getNativeChatAgentProfile(agent),
      undefined,
      null,
      [{ name: 'ru' }, { name: 'en' }]
    )
    if (menu.mode !== 'slash' || menu.items[0]?.kind !== 'skill') {
      throw new Error(`Missing skill for ${draft}`)
    }
    const skill = menu.items[0]
    return [skill.token, Boolean(skill.unavailableReason)]
  }

  expect(pick('opencode2', '/ru /en', 3)).toEqual(['/ru', false])
  expect(pick('opencode2', '/ru /en')).toEqual(['/en', true])
  expect(pick('opencode', 'text /ru more', 8)).toEqual(['/ru', true])
  expect(pick('opencode2', 'text /ru')).toEqual(['/ru', true])
  expect(pick('claude', 'text /ru')).toEqual(['/ru', false])
})
