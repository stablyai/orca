import { expect, it } from 'vitest'
import {
  discordPeopleFound,
  foundAsMember,
  larkPeopleFound,
  telegramPeopleFound
} from './bot-people-found'

const GUILD = '111111111111111111'

it('saves a Discord answer as roles, highest first and without @everyone, then people', () => {
  const found = discordPeopleFound(GUILD, {
    roles: [
      { id: `&${GUILD}`, name: 'everyone, renamed', color: 0, position: 0 },
      { id: '&222222222222222222', name: 'design', color: 0x5865f2, position: 5 },
      { id: '&333333333333333333', name: 'ops', color: 0x00ff0a, position: 10 },
      { id: '&444444444444444444', name: '  @Everyone ', color: 0, position: 20 }
    ],
    people: [{ id: '555555555555555555', name: 'Ines Duarte', handle: 'ines.d', lastSeenAt: 1 }],
    complete: false
  })
  const stamp = { source: 'discord' as const, workspaceId: GUILD }
  expect(found.members.map((entry) => foundAsMember(entry, stamp))).toEqual([
    { id: '&333333333333333333', name: '@ops', kind: 'role', ...stamp },
    { id: '&222222222222222222', name: '@design', kind: 'role', ...stamp },
    { id: '555555555555555555', name: 'Ines Duarte', ...stamp }
  ])
  expect(found.complete).toBe(false)
})

it('saves a Lark group as a group, an app as an app, and a person as neither', () => {
  const found = larkPeopleFound({
    groups: [{ chatId: 'oc_1', name: 'Launch crew' }],
    people: [
      { openId: 'ou_1', name: 'Wen Li' },
      { openId: 'ou_2', name: 'Helper', app: true }
    ]
  })
  const stamp = { source: 'lark' as const, workspaceId: 'cli_00000000000000aa' }
  expect(found.members.map((entry) => foundAsMember(entry, stamp))).toEqual([
    { id: 'oc_1', name: 'Launch crew', kind: 'group', ...stamp },
    { id: 'ou_1', name: 'Wen Li', ...stamp },
    { id: 'ou_2', name: 'Helper', kind: 'app', ...stamp }
  ])
})

it('saves a Telegram person by their id, not their changeable username', () => {
  const { members } = telegramPeopleFound({
    people: [{ userId: '501', name: 'Leo Marchetti', username: '@leomarch' }]
  })
  expect(members).toEqual([{ id: '501', name: 'Leo Marchetti', handle: '@leomarch' }])
  expect(foundAsMember(members[0]!, { source: 'telegram', workspaceId: '7000000001' })).toEqual({
    id: '501',
    name: 'Leo Marchetti',
    source: 'telegram',
    workspaceId: '7000000001'
  })
})
