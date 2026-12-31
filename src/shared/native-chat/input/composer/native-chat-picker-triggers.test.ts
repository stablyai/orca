// Opening `/` inside `src/components` would offer a skill in place of a path. Missing
// `/` after `帮我` would hide that menu from CJK drafts that have no space to type.
import { expect, it } from 'vitest'
import type { NativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import {
  deriveComposerAutocomplete,
  isSkillPickerTriggered
} from './native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from './native-chat-picker-items'
import { applyPickerSuggestion } from './native-chat-picker-triggers'

const profile: NativeChatAgentProfile = {
  skillPrefix: '/',
  skillSourceOwner: 'claude'
}

const dollarProfile: NativeChatAgentProfile = {
  skillPrefix: '$',
  skillSourceOwner: 'codex'
}

const review: NativeChatPickerItem = {
  kind: 'command',
  id: 'review',
  name: 'review',
  token: '/review',
  skillCollision: false
}

function menu(draft: string, agent: NativeChatAgentProfile = profile) {
  return deriveComposerAutocomplete(draft, draft.length, [], [], agent)
}

it('opens the slash menu after Han text with the query after the slash', () => {
  expect(menu('帮我/review')).toMatchObject({
    mode: 'slash',
    query: 'review',
    prefix: '/',
    dispatchable: false
  })
  expect(isSkillPickerTriggered('帮我/review', profile)).toBe(true)
})

it('opens the slash menu after Han text when the query is still empty', () => {
  expect(menu('帮我/')).toMatchObject({
    mode: 'slash',
    query: '',
    prefix: '/',
    dispatchable: false
  })
  expect(isSkillPickerTriggered('帮我/', profile)).toBe(true)
})

it('opens the slash menu when CJK punctuation from the mention set is immediately before the slash', () => {
  expect(menu('。/review')).toMatchObject({
    mode: 'slash',
    query: 'review',
    prefix: '/',
    dispatchable: false
  })
  expect(isSkillPickerTriggered('。/review', profile)).toBe(true)
})

it('keeps ASCII paths and URLs out of the slash menu', () => {
  expect(menu('src/components')).toEqual({ mode: 'none' })
  expect(menu('https://example.com')).toEqual({ mode: 'none' })
  expect(isSkillPickerTriggered('src/components', profile)).toBe(false)
  expect(isSkillPickerTriggered('https://example.com', profile)).toBe(false)
})

it('still opens the slash menu when whitespace precedes the slash', () => {
  expect(menu('help /review')).toMatchObject({
    mode: 'slash',
    query: 'review',
    prefix: '/',
    dispatchable: false
  })
  expect(isSkillPickerTriggered('help /review', profile)).toBe(true)
})

it('still opens a leading slash command and marks it dispatchable', () => {
  expect(menu('/review')).toMatchObject({
    mode: 'slash',
    query: 'review',
    prefix: '/',
    dispatchable: true
  })
  expect(isSkillPickerTriggered('/review', profile)).toBe(true)
})

it('replaces only the slash query and leaves the Han text before it', () => {
  const draft = '帮我/rev'
  expect(applyPickerSuggestion(draft, draft.length, review)).toEqual({
    draft: '帮我/review ',
    caret: 10,
    insertedToken: '/review',
    replacedEnd: draft.length
  })
})

it('keeps a skill: query through a later slash and stops an ordinary query at one', () => {
  expect(menu('帮我/skill:pkg/name')).toMatchObject({ mode: 'slash', query: 'skill:pkg/name' })
  expect(menu('帮我/foo/bar')).toEqual({ mode: 'none' })
})

it('leaves the dollar skill sigil requiring whitespace', () => {
  expect(menu('note $review', dollarProfile)).toMatchObject({
    mode: 'slash',
    query: 'review',
    prefix: '$',
    dispatchable: false
  })
  expect(menu('笔记$review', dollarProfile)).toEqual({ mode: 'none' })
  expect(isSkillPickerTriggered('笔记$review', dollarProfile)).toBe(false)
})
