import { expect, it } from 'vitest'
import {
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from './bot-group'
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

const reportedTurn: BotGroupTurn = {
  operationId: 'automation',
  botId: 'scout',
  botName: 'Scout',
  agent: 'codex',
  avatar: null,
  sessionId: 'scout-session',
  answer: 'Peer finding',
  reply: 'Report done'
}
const source: BotGroupMessage = {
  ...recent.messages[0],
  id: 'source',
  sequence: 1,
  turns: [reportedTurn]
}
const report: BotGroupMessage = {
  ...recent.messages[0],
  id: 'report:automation',
  sequence: 51,
  author: { kind: 'bot', id: 'scout', name: 'Scout' },
  text: 'Report done',
  reportOperationId: 'automation',
  reportSourceMessageId: 'source',
  turns: [reportedTurn]
}

it('keeps a promoted turn on the report only when its source is on a retained page', () => {
  const current = { ...recent, messages: [source, ...recent.messages] }
  const next = reduceBotGroupTranscript(current, {
    kind: 'recent',
    page: { ...recent, messages: [...recent.messages, report] }
  })
  expect(
    next?.messages.map(({ id, turns }) => [id, turns.map(({ operationId }) => operationId)])
  ).toEqual([
    ['source', []],
    ['current-post', []],
    ['report:automation', ['automation']]
  ])
})

it('keeps a separate peer answer in context beside the published report text', () => {
  const text = botGroupContext(
    [source, report],
    new Map([['automation', 'Peer finding\n\nReport done']]),
    { botId: 'writer', sessionId: 'writer-session' }
  )
  expect(text.match(/Peer finding/g)).toHaveLength(1)
  expect(text.match(/Report done/g)).toHaveLength(1)
})
