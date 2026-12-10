import { expect, it } from 'vitest'
import { botItemNotificationTarget } from './bot-notification-pane-keys'

it('recognizes item notifications only for a bot folder and an item key', () => {
  const uid = '367a77e9-41d8-480b-9060-d2612519b6cc'
  const folder = 'folder:bot-home'
  expect(botItemNotificationTarget(folder, `bot-item:${uid}`)).toEqual({
    worktreeId: 'folder:bot-home',
    itemUid: '367a77e9-41d8-480b-9060-d2612519b6cc'
  })
  expect(botItemNotificationTarget(folder, `terminal-tab:${uid}`)).toBeUndefined()
  expect(botItemNotificationTarget(folder, 'bot-item:')).toBeUndefined()
  expect(botItemNotificationTarget('repo::/workspace', `bot-item:${uid}`)).toBeUndefined()
})
