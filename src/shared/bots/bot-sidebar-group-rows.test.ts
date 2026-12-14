import { describe, expect, it } from 'vitest'
import type { BotSidebarEntry } from './bot-sidebar-entries'
import {
  getBotSidebarListRows,
  getVisibleBotSidebarEntries,
  type BotSidebarListRow
} from './bot-sidebar-group-rows'

type Bot = { hostId: string; id: string }
type Group = {
  hostId: string
  id: string
  members: string[]
  remote?: { host: string; id: string }[]
}
type Entry = BotSidebarEntry<Bot, Group, string>
type Row = BotSidebarListRow<Bot, Group, string>

// Row keys are host-qualified, as the desktop keys them: the same id on two hosts is two bots.
const key = (owner: { hostId: string; id: string }): string => `${owner.hostId}/${owner.id}`
const bot = (id: string, hostId = 'local'): Entry => ({
  kind: 'bot',
  id: key({ hostId, id }),
  bot: { hostId, id },
  home: `home-${id}`
})
const group = (
  id: string,
  members: string[],
  options: { hostId?: string; remote?: { host: string; id: string }[] } = {}
): Entry => {
  const hostId = options.hostId ?? 'local'
  return {
    kind: 'group',
    id: key({ hostId, id }),
    group: { hostId, id, members, ...(options.remote ? { remote: options.remote } : {}) },
    home: `home-${id}`
  }
}
const memberIdsOf = (owner: Group): string[] => [
  ...owner.members.map((id) => key({ hostId: owner.hostId, id })),
  ...(owner.remote ?? []).map((member) => key({ hostId: member.host, id: member.id }))
]

/** What the list draws, line by line: a group row, its members while open, a bot row. */
function lines(rows: readonly Row[]): string[] {
  return rows.flatMap((row) =>
    row.kind === 'group'
      ? [
          `group ${row.id}${row.open ? ' open' : ''}`,
          ...(row.open ? row.members : []).map((member) => `  ${member.id}`)
        ]
      : [`bot ${row.id}`]
  )
}

it('keeps folded members out of batch selection and takes the first visible copy of a shared bot', () => {
  const rows = getBotSidebarListRows(
    [
      bot('solo'),
      bot('shared'),
      bot('hidden'),
      group('a', ['hidden', 'shared']),
      group('b', ['shared']),
      group('c', ['shared'])
    ],
    memberIdsOf,
    'local/b'
  )
  const bothOpen = rows.map((row) =>
    row.kind === 'group' && row.id === 'local/c' ? { ...row, open: true } : row
  )
  expect(getVisibleBotSidebarEntries(bothOpen).map((entry) => entry.id)).toEqual([
    'local/a',
    'local/b',
    'local/shared',
    'local/c',
    'local/solo'
  ])
})

describe('getBotSidebarListRows', () => {
  it('lists a bot under every group it is in, or once at the bottom, never both', () => {
    const entries = [
      bot('triage'),
      group('research', ['lead', 'scout', 'shared']),
      bot('scout'),
      group('release', ['shared', 'qa']),
      bot('shared'),
      bot('lead'),
      bot('qa'),
      bot('planner')
    ]
    // Members keep the room's order, not the list's; only the open group unfolds.
    expect(lines(getBotSidebarListRows(entries, memberIdsOf, 'local/research'))).toEqual([
      'group local/research open',
      '  local/lead',
      '  local/scout',
      '  local/shared',
      'group local/release',
      'bot local/triage',
      'bot local/planner'
    ])
    expect(lines(getBotSidebarListRows(entries, memberIdsOf, 'local/release'))).toEqual([
      'group local/research',
      'group local/release open',
      '  local/shared',
      '  local/qa',
      'bot local/triage',
      'bot local/planner'
    ])
  })

  it("matches members on their own host, and lists a paired computer's member after local ones", () => {
    const entries = [
      group('research', ['scout'], { remote: [{ host: 'runtime:side-pc', id: 'reader' }] }),
      bot('scout'),
      bot('scout', 'runtime:side-pc'),
      bot('reader', 'runtime:side-pc'),
      group('build', ['qa'], { hostId: 'runtime:side-pc' }),
      bot('qa', 'runtime:side-pc'),
      bot('qa')
    ]
    expect(lines(getBotSidebarListRows(entries, memberIdsOf, 'local/research'))).toEqual([
      'group local/research open',
      '  local/scout',
      '  runtime:side-pc/reader',
      'group runtime:side-pc/build',
      'bot runtime:side-pc/scout',
      'bot local/qa'
    ])
  })

  it('never unfolds a group with no listed member, or an open key left by a deleted group', () => {
    // `hidden` lists no member: its one bot is not in the list (deleted, or hidden by a filter).
    const entries = [group('empty', []), group('hidden', ['sleeper']), bot('triage')]
    const folded = ['group local/empty', 'group local/hidden', 'bot local/triage']
    expect(lines(getBotSidebarListRows(entries, memberIdsOf, 'local/hidden'))).toEqual(folded)
    expect(lines(getBotSidebarListRows(entries, memberIdsOf, 'local/gone'))).toEqual(folded)
  })
})
