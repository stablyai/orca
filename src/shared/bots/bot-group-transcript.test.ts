import { expect, it } from 'vitest'
import type { BotGroup } from './bot-group'
import { reduceBotGroupTranscript, type BotGroupTranscript } from './bot-group-transcript'

const group: BotGroup = {
  id: 'release',
  name: 'Release',
  hostId: 'local',
  revision: 1,
  folder: '/release',
  folderWorkspaceId: 'folder:release',
  createdAt: 1,
  members: [],
  replyMode: { kind: 'mentions' }
}

const recent: BotGroupTranscript = {
  group: { ...group, placementRevision: 2 },
  messages: [
    {
      id: 'current-post',
      groupId: group.id,
      sequence: 50,
      author: { kind: 'owner' },
      text: 'Release notes',
      createdAt: 2,
      turns: []
    }
  ],
  hasEarlier: true
}

it('ignores older placement snapshots from in-flight reads of the same room', () => {
  const stale: BotGroupTranscript = {
    group: { ...group, placementRevision: 1 },
    messages: [
      {
        id: 'earlier-post',
        groupId: group.id,
        sequence: 49,
        author: { kind: 'owner' },
        text: 'Release files',
        createdAt: 1,
        turns: []
      }
    ],
    hasEarlier: false
  }
  expect(
    reduceBotGroupTranscript(recent, {
      kind: 'earlier',
      page: { ...stale, beforeSequence: 50 }
    })
  ).toEqual(recent)
  expect(reduceBotGroupTranscript(recent, { kind: 'recent', page: stale })).toEqual(recent)
})

it('opens another group even if its placement revision is lower', () => {
  const next: BotGroupTranscript = {
    group: { ...group, id: 'support', placementRevision: 0 },
    messages: [],
    hasEarlier: false
  }
  expect(reduceBotGroupTranscript(recent, { kind: 'recent', page: next })).toEqual(next)
})
