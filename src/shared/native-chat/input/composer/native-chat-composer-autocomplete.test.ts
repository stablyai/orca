import { expect, it } from 'vitest'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'

it('offers OpenCode skills only where they lead a chat prompt', () => {
  function rows(
    agent: 'opencode' | 'opencode2' | 'claude',
    draft: string,
    caret = draft.length,
    chatPrompt = true,
    hostSetsMode = false
  ) {
    const profile = getNativeChatAgentProfile(agent)
    const menu = deriveComposerAutocomplete(
      draft,
      caret,
      [{ name: 'run' }, { name: 'ru', kindUnspecified: true }],
      [],
      profile,
      undefined,
      null,
      [{ name: 'ru' }, { name: 'en' }],
      undefined,
      undefined,
      chatPrompt && profile?.skillsOnlyAtStart,
      hostSetsMode ? agent : undefined
    )
    return menu.mode === 'slash' ? menu.items.map(({ kind, token }) => `${kind} ${token}`) : menu
  }

  expect(rows('opencode2', '/ru /en', 3)).toEqual(['command /run', 'skill /ru'])
  expect(rows('opencode2', '/ru /en')).toEqual({ mode: 'none', triggerKey: '/:4' })
  expect(rows('opencode', 'text /ru more', 8)).toEqual(['command /run'])
  expect(rows('opencode2', 'text /ru')).toEqual(['command /run'])
  for (const draft of ['/btw /ru', '/side\n/ru', ' /ru', '\n\n/ru']) {
    expect(rows('opencode', draft)).toEqual(['command /run', 'skill /ru'])
  }
  expect(rows('opencode', '/btw why /ru')).toEqual(['command /run'])
  expect(rows('opencode', '> quoted\n\n/btw /ru')).toEqual(['command /run'])
  for (const draft of ['/plan /ru', '/default /ru', '/plan\n/ru']) {
    expect(rows('opencode', draft, undefined, true, true)).toEqual(['command /run', 'skill /ru'])
  }
  const planPrompt = rows('opencode', '/plan why /ru', undefined, true, true)
  expect(planPrompt).toEqual(['command /run'])
  expect(rows('opencode', '/plan /ru')).toEqual(['command /run'])
  const botComment = rows('opencode', 'text /ru', undefined, false)
  expect(botComment).toEqual(['command /run', 'skill /ru'])
  expect(rows('claude', 'text /ru')).toEqual(['command /run', 'skill /ru'])
})
