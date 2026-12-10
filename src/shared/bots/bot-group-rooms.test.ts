import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import {
  resolveBotGroupRoomAt,
  splitBotGroupRooms,
  type BotGroupRoomItem,
  type BotGroupRoomTimestampSource
} from './bot-group-rooms'
import {
  botGroupRoomStatus,
  botGroupRoomStatusOf,
  type BotGroupRoomStatus
} from './bot-group-status'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = 1_750_000_000_000

function mainRoom(at?: number | null, status: BotGroupRoomStatus = 'idle'): BotGroupRoomItem {
  return { id: 'group-1', isMain: true, at, status }
}

function threadRoom(id: string, at: number, status: BotGroupRoomStatus = 'idle'): BotGroupRoomItem {
  return { id, isMain: false, at, status }
}

function statusEntry(
  sessionId: string,
  state: AgentStatusEntry['state'],
  updatedAt = NOW
): AgentStatusEntry {
  return {
    paneKey: chatPaneKey(sessionId),
    state,
    prompt: '',
    updatedAt,
    stateStartedAt: updatedAt,
    stateHistory: []
  }
}

describe('splitBotGroupRooms and resolveBotGroupRoomAt', () => {
  it('S-01: returns empty list with hasThreads=false when only Main exists', () => {
    const result = splitBotGroupRooms([mainRoom(NOW - HOUR)], NOW)
    expect(result).toEqual({ hasThreads: false, visible: [], older: [] })
  })

  it('S-02: keeps Main first even when Main is oldest or missing a timestamp', () => {
    const oldestMain = splitBotGroupRooms(
      [threadRoom('t1', NOW - MINUTE), mainRoom(NOW - 30 * DAY), threadRoom('t2', NOW - 2 * HOUR)],
      NOW
    )
    expect(oldestMain.hasThreads).toBe(true)
    expect(oldestMain.visible.map((room) => room.id)).toEqual(['group-1', 't1', 't2'])
    expect(oldestMain.older).toEqual([])

    const undatedMain = splitBotGroupRooms(
      [threadRoom('t1', NOW - MINUTE), mainRoom(undefined), threadRoom('t2', NOW - HOUR)],
      NOW
    )
    expect(undatedMain.visible.map((room) => room.id)).toEqual(['group-1', 't1', 't2'])
  })

  it('S-03: sorts threads newest to oldest by effective timestamp', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - 5 * HOUR),
        threadRoom('t-old', NOW - 6 * HOUR),
        threadRoom('t-new', NOW - 10 * MINUTE),
        threadRoom('t-mid', NOW - 2 * HOUR)
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual(['group-1', 't-new', 't-mid', 't-old'])
    expect(result.older).toEqual([])
  })

  it('S-04: falls back to createdAt for threads without messages for ordering and 24h activity', () => {
    const group: BotGroupRoomTimestampSource = {
      id: 'group-1',
      createdAt: NOW - 10 * DAY,
      roomLatestAt: {
        '': NOW - 3 * HOUR,
        'thread-b': NOW - 2 * HOUR
      },
      threads: [
        { id: 'thread-a', createdAt: NOW - HOUR, members: [] },
        { id: 'thread-b', createdAt: NOW - 12 * HOUR, members: [] },
        { id: 'thread-c', createdAt: NOW - 26 * HOUR, members: [] }
      ]
    }
    const atA = resolveBotGroupRoomAt(group, 'thread-a')
    const atB = resolveBotGroupRoomAt(group, 'thread-b')
    const atC = resolveBotGroupRoomAt(group, 'thread-c')
    expect(atA).toBe(NOW - HOUR)
    expect(atB).toBe(NOW - 2 * HOUR)
    expect(atC).toBe(NOW - 26 * HOUR)

    const result = splitBotGroupRooms(
      [
        mainRoom(resolveBotGroupRoomAt(group, group.id)),
        threadRoom('thread-c', atC!),
        threadRoom('thread-b', atB!),
        threadRoom('thread-a', atA!)
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual(['group-1', 'thread-a', 'thread-b'])
    expect(result.older.map((room) => room.id)).toEqual(['thread-c'])
  })

  it('S-05: does not use thread latest as Main activity when roomLatestAt is present, and keeps legacy fallback when absent', () => {
    const withThreadLatest: BotGroupRoomTimestampSource = {
      id: 'group-1',
      createdAt: NOW - 10 * DAY,
      latest: { authorName: null, text: 'hello', at: NOW - HOUR },
      roomLatestAt: { 'thread-1': NOW - HOUR },
      threads: [{ id: 'thread-1', createdAt: NOW - 2 * DAY, members: [] }]
    }
    expect(resolveBotGroupRoomAt(withThreadLatest, 'group-1')).toBe(NOW - 10 * DAY)
    expect(resolveBotGroupRoomAt(withThreadLatest, 'thread-1')).toBe(NOW - HOUR)

    const withoutLatest: BotGroupRoomTimestampSource = {
      id: 'group-1',
      createdAt: NOW - 10 * DAY,
      roomLatestAt: {},
      threads: [{ id: 'thread-1', createdAt: NOW - 2 * DAY, members: [] }]
    }
    expect(resolveBotGroupRoomAt(withoutLatest, 'group-1')).toBe(NOW - 10 * DAY)
    expect(resolveBotGroupRoomAt(withoutLatest, 'thread-1')).toBe(NOW - 2 * DAY)

    const legacyHostWithLatest: BotGroupRoomTimestampSource = {
      id: 'group-1',
      createdAt: NOW - 7 * DAY,
      latest: { authorName: null, text: 'hello', at: NOW - 4 * HOUR },
      threads: [{ id: 'thread-1', createdAt: NOW - 2 * DAY, members: [] }]
    }
    expect(resolveBotGroupRoomAt(legacyHostWithLatest, 'group-1')).toBe(NOW - 4 * HOUR)

    const legacyHost: BotGroupRoomTimestampSource = {
      id: 'group-1',
      createdAt: NOW - 7 * DAY,
      threads: [
        { id: 'thread-old', createdAt: NOW - 3 * DAY, members: [] },
        { id: 'thread-new', createdAt: NOW - 2 * HOUR, members: [] }
      ]
    }
    expect(resolveBotGroupRoomAt(legacyHost, 'group-1')).toBe(NOW - 7 * DAY)
    const split = splitBotGroupRooms(
      [
        mainRoom(resolveBotGroupRoomAt(legacyHost, 'group-1')),
        ...legacyHost.threads!.map((thread) =>
          threadRoom(thread.id, resolveBotGroupRoomAt(legacyHost, thread.id)!)
        )
      ],
      NOW
    )
    expect(split.visible.map((room) => room.id)).toEqual(['group-1', 'thread-new'])
    expect(split.older.map((room) => room.id)).toEqual(['thread-old'])
  })

  it('S-06: treats <24h, working, unread, and permission threads as active and >24h idle read as inactive', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - 5 * DAY),
        threadRoom('t-23h59m', NOW - (23 * HOUR + 59 * MINUTE), 'idle'),
        threadRoom('t-24h01m', NOW - (24 * HOUR + MINUTE), 'idle'),
        threadRoom('t-3d-working', NOW - 3 * DAY, 'working'),
        threadRoom('t-3d-unread', NOW - 3 * DAY - MINUTE, 'unread'),
        threadRoom('t-3d-permission', NOW - 3 * DAY - 2 * MINUTE, 'permission')
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual([
      'group-1',
      't-23h59m',
      't-3d-working',
      't-3d-unread',
      't-3d-permission'
    ])
    expect(result.older.map((room) => room.id)).toEqual(['t-24h01m'])
  })

  it('S-07: caps direct threads at 5 active and places the 6th active thread in older', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - 10 * HOUR),
        threadRoom('t1', NOW - 1 * HOUR),
        threadRoom('t2', NOW - 2 * HOUR),
        threadRoom('t3', NOW - 3 * HOUR),
        threadRoom('t4', NOW - 4 * HOUR),
        threadRoom('t5', NOW - 5 * HOUR),
        threadRoom('t6', NOW - 6 * HOUR)
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual(['group-1', 't1', 't2', 't3', 't4', 't5'])
    expect(result.older.map((room) => room.id)).toEqual(['t6'])
  })

  it('S-08: does not pad fewer than 5 active threads with inactive threads', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - 10 * DAY),
        threadRoom('a1', NOW - 1 * HOUR),
        threadRoom('a2', NOW - 2 * HOUR),
        threadRoom('a3', NOW - 3 * HOUR),
        threadRoom('i1', NOW - 2 * DAY),
        threadRoom('i2', NOW - 3 * DAY),
        threadRoom('i3', NOW - 4 * DAY),
        threadRoom('i4', NOW - 5 * DAY)
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual(['group-1', 'a1', 'a2', 'a3'])
    expect(result.older.map((room) => room.id)).toEqual(['i1', 'i2', 'i3', 'i4'])
  })

  it('S-09: always shows an inactive foreground thread directly and excludes it from older', () => {
    const rooms = [
      mainRoom(NOW - 10 * DAY),
      threadRoom('a1', NOW - 1 * HOUR),
      threadRoom('a2', NOW - 2 * HOUR),
      threadRoom('i1', NOW - 2 * DAY),
      threadRoom('i-front', NOW - 3 * DAY),
      threadRoom('i2', NOW - 4 * DAY)
    ]
    const withoutFront = splitBotGroupRooms(rooms, NOW)
    const withFront = splitBotGroupRooms(rooms, NOW, 'i-front')

    expect(withoutFront.older.map((room) => room.id)).toEqual(['i1', 'i-front', 'i2'])
    expect(withFront.visible.map((room) => room.id)).toEqual(['group-1', 'a1', 'a2', 'i-front'])
    expect(withFront.older.map((room) => room.id)).toEqual(['i1', 'i2'])
    expect(withFront.older).toHaveLength(withoutFront.older.length - 1)
  })

  it('S-10: shows 6 threads directly when 6+ are active and foreground is outside the top 5', () => {
    const sixActive = [
      mainRoom(NOW - 10 * HOUR),
      threadRoom('t1', NOW - 1 * HOUR),
      threadRoom('t2', NOW - 2 * HOUR),
      threadRoom('t3', NOW - 3 * HOUR),
      threadRoom('t4', NOW - 4 * HOUR),
      threadRoom('t5', NOW - 5 * HOUR),
      threadRoom('t6', NOW - 6 * HOUR)
    ]
    const resultSix = splitBotGroupRooms(sixActive, NOW, 't6')
    expect(resultSix.visible.map((room) => room.id)).toEqual([
      'group-1',
      't1',
      't2',
      't3',
      't4',
      't5',
      't6'
    ])
    expect(resultSix.older).toEqual([])

    const sevenActive = [...sixActive, threadRoom('t7', NOW - 7 * HOUR)]
    const resultSeven = splitBotGroupRooms(sevenActive, NOW, 't7')
    expect(resultSeven.visible.map((room) => room.id)).toEqual([
      'group-1',
      't1',
      't2',
      't3',
      't4',
      't5',
      't7'
    ])
    expect(resultSeven.older.map((room) => room.id)).toEqual(['t6'])
  })

  it('S-11: leaves thread partitioning unchanged when frontRoomId is Main or absent', () => {
    const rooms = [
      mainRoom(NOW - 10 * HOUR),
      threadRoom('t1', NOW - 1 * HOUR),
      threadRoom('t2', NOW - 2 * HOUR),
      threadRoom('t3', NOW - 3 * HOUR),
      threadRoom('t4', NOW - 4 * HOUR),
      threadRoom('t5', NOW - 5 * HOUR),
      threadRoom('t6', NOW - 6 * HOUR),
      threadRoom('i1', NOW - 2 * DAY)
    ]
    const noFront = splitBotGroupRooms(rooms, NOW)
    const nullFront = splitBotGroupRooms(rooms, NOW, null)
    const mainFront = splitBotGroupRooms(rooms, NOW, 'group-1')

    expect(mainFront).toEqual(noFront)
    expect(nullFront).toEqual(noFront)
  })

  it('S-12: sorts threads in older newest to oldest', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - 20 * DAY),
        threadRoom('active', NOW - HOUR),
        threadRoom('old-4', NOW - 5 * DAY),
        threadRoom('old-2', NOW - 3 * DAY),
        threadRoom('old-1', NOW - 2 * DAY),
        threadRoom('old-3', NOW - 4 * DAY)
      ],
      NOW
    )
    expect(result.older.map((room) => room.id)).toEqual(['old-1', 'old-2', 'old-3', 'old-4'])
  })

  it('S-13: orders equal-timestamp threads deterministically across repeated calls', () => {
    const sameAt = NOW - 2 * HOUR
    const inputA = [
      mainRoom(NOW - DAY),
      threadRoom('t-beta', sameAt),
      threadRoom('t-alpha', sameAt)
    ]
    const inputB = [
      mainRoom(NOW - DAY),
      threadRoom('t-alpha', sameAt),
      threadRoom('t-beta', sameAt)
    ]

    const first = splitBotGroupRooms(inputA, NOW).visible.map((room) => room.id)
    const second = splitBotGroupRooms(inputA, NOW).visible.map((room) => room.id)
    const permuted = splitBotGroupRooms(inputB, NOW).visible.map((room) => room.id)

    expect(first).toEqual(['group-1', 't-alpha', 't-beta'])
    expect(second).toEqual(first)
    expect(permuted).toEqual(first)
  })

  it('S-14: handles timestamps after now (clock skew) without error and sorts them first', () => {
    const result = splitBotGroupRooms(
      [
        mainRoom(NOW - HOUR),
        threadRoom('t-now', NOW - MINUTE),
        threadRoom('t-future', NOW + 10 * MINUTE),
        threadRoom('t-earlier', NOW - 2 * HOUR)
      ],
      NOW
    )
    expect(result.visible.map((room) => room.id)).toEqual([
      'group-1',
      't-future',
      't-now',
      't-earlier'
    ])
    expect(result.older).toEqual([])
  })
})

describe('botGroupRoomStatus', () => {
  const group = {
    id: 'group-1',
    members: [
      { botId: 'bot-a', sessionId: 'bot-group-member-main-a' },
      { botId: 'bot-b', sessionId: 'bot-group-member-main-b' }
    ],
    threads: [
      {
        id: 'thread-t',
        createdAt: NOW - 2 * HOUR,
        members: [
          { botId: 'bot-a', sessionId: 'bot-group-member-t-a' },
          { botId: 'bot-b', sessionId: 'bot-group-member-t-b' }
        ]
      },
      {
        id: 'thread-u',
        createdAt: NOW - HOUR,
        members: [
          { botId: 'bot-a', sessionId: 'bot-group-member-u-a' },
          { botId: 'bot-b', sessionId: 'bot-group-member-u-b' }
        ]
      }
    ]
  }

  it('S-16: prioritizes permission > working > unread > idle for a room', () => {
    const workingOnly = new Map<string, AgentStatusEntry>([
      [chatPaneKey('bot-group-member-t-a'), statusEntry('bot-group-member-t-a', 'working')]
    ])
    expect(botGroupRoomStatus(group, 'thread-t', workingOnly, NOW, false)).toBe('working')
    expect(botGroupRoomStatus(group, 'thread-t', workingOnly, NOW, true)).toBe('working')

    const permissionAndWorking = new Map<string, AgentStatusEntry>([
      [chatPaneKey('bot-group-member-t-a'), statusEntry('bot-group-member-t-a', 'working')],
      [chatPaneKey('bot-group-member-t-b'), statusEntry('bot-group-member-t-b', 'waiting')]
    ])
    expect(botGroupRoomStatus(group, 'thread-t', permissionAndWorking, NOW, true)).toBe(
      'permission'
    )

    const empty = new Map<string, AgentStatusEntry>()
    expect(botGroupRoomStatus(group, 'thread-t', empty, NOW, true)).toBe('unread')
    expect(botGroupRoomStatus(group, 'thread-t', empty, NOW, false)).toBe('idle')
  })

  it('S-17: isolates room status across threads and applies the same priority to Main', () => {
    const uWorking = new Map<string, AgentStatusEntry>([
      [chatPaneKey('bot-group-member-u-a'), statusEntry('bot-group-member-u-a', 'working')]
    ])
    expect(botGroupRoomStatus(group, 'thread-u', uWorking, NOW, false)).toBe('working')
    expect(botGroupRoomStatus(group, 'thread-t', uWorking, NOW, false)).toBe('idle')
    expect(botGroupRoomStatus(group, 'group-1', uWorking, NOW, false)).toBe('idle')

    const mainWorking = new Map<string, AgentStatusEntry>([
      [chatPaneKey('bot-group-member-main-a'), statusEntry('bot-group-member-main-a', 'working')]
    ])
    expect(botGroupRoomStatus(group, 'group-1', mainWorking, NOW, false)).toBe('working')
    expect(botGroupRoomStatus(group, 'group-1', mainWorking, NOW, true)).toBe('working')
    expect(botGroupRoomStatus(group, 'thread-t', mainWorking, NOW, false)).toBe('idle')

    const mainPermission = new Map<string, AgentStatusEntry>([
      [chatPaneKey('bot-group-member-main-a'), statusEntry('bot-group-member-main-a', 'working')],
      [chatPaneKey('bot-group-member-main-b'), statusEntry('bot-group-member-main-b', 'blocked')]
    ])
    expect(botGroupRoomStatus(group, 'group-1', mainPermission, NOW, true)).toBe('permission')
    expect(botGroupRoomStatus(group, 'thread-u', mainPermission, NOW, false)).toBe('idle')

    const none = new Map<string, AgentStatusEntry>()
    expect(botGroupRoomStatus(group, 'group-1', none, NOW, true)).toBe('unread')
    expect(botGroupRoomStatus(group, 'group-1', none, NOW, false)).toBe('idle')

    // Mirror reader helper (`botGroupRoomStatusOf`) follows the same scoping and priority.
    expect(
      botGroupRoomStatusOf(group, 'group-1', (paneKey) => mainPermission.get(paneKey), true)
    ).toBe('permission')
  })
})
