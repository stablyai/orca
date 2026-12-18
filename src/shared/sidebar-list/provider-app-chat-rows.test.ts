import { describe, expect, it } from 'vitest'
import type { ProviderAppChat } from '../ai-vault/contracts/provider-app-chat-types'
import type { Repo } from '../repository/repo-types'
import { groupProviderAppChatsByRepo } from './provider-app-chat-rows'

const LOCAL: Repo = {
  id: 'p',
  path: 'C:\\Repos\\Demo',
  displayName: 'demo',
  badgeColor: '',
  addedAt: 0
}
// Same project id registered on a runtime host as well; a header may carry either.
const RUNTIME: Repo = { ...LOCAL, path: '/srv/demo', executionHostId: 'runtime:box' }

function chat(id: string, parent: string | null, updatedAt: number): ProviderAppChat {
  return {
    agent: 'claude',
    sessionId: `s-${id}`,
    appChatId: id,
    parentAppChatId: parent,
    title: id,
    folder: 'c:/repos/demo/',
    updatedAt,
    pinned: false
  }
}

describe('groupProviderAppChatsByRepo', () => {
  it('nests every level, keeps looped records, and files rows under the local registration', () => {
    const chats = [
      chat('a', null, 1),
      chat('b', 'a', 2),
      chat('c', 'b', 3),
      chat('loop1', 'loop2', 5),
      chat('loop2', 'loop1', 4)
    ]
    const entries = groupProviderAppChatsByRepo(chats, [LOCAL, RUNTIME], 'local').get('p') ?? []
    expect(entries.map((entry) => `${entry.chat.appChatId}@${entry.depth}`)).toEqual([
      'a@0',
      'b@1',
      'c@2',
      'loop1@0',
      'loop2@1'
    ])
    expect(new Set(entries.map((entry) => entry.repo))).toEqual(new Set([LOCAL]))
  })
})
