// Which runs a Chats list folds: only finished runs of one automation, by id, that follow each other.
import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { BotChatTreeReadSchema } from './bot-chat-tree-schema'
import {
  botChatListView,
  botChatRunKeys,
  botChatRunsOpen,
  withBotChatRunsToggled
} from './bot-chat-tree-view'

const chat = (chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
  chatId,
  title: 'Check open reviews',
  origin: 'automation',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  ...extra
})
const run = (chatId: string, foldableRunOf = 'a', extra: Partial<BotChatTreeChat> = {}) =>
  chat(chatId, { foldableRunOf, ...extra })
const list = (
  chats: BotChatTreeChat[],
  options: { steps?: number; held?: (chat: BotChatTreeChat) => boolean } = {}
) => botChatListView(chats, { steps: 0, query: '', search: null, ...options })
const shown = (chats: BotChatTreeChat[], held?: (chat: BotChatTreeChat) => boolean) =>
  list(chats, { held }).found.map((row) => [
    row.chat.chatId,
    ...(row.olderRuns?.chats.map((older) => older.chatId) ?? [])
  ])

describe('folded automation runs', () => {
  it('folds by automation id, never to hide one run, and keeps the order', () => {
    expect(
      shown([
        run('a5'),
        run('a4', 'a', { title: 'Old name' }),
        run('a3'),
        run('b2', 'b'),
        run('b1', 'b'),
        run('a2'),
        run('a1')
      ])
    ).toEqual([['a5', 'a4', 'a3'], ['b2'], ['b1'], ['a2'], ['a1']])
  })

  it('ends a group at a chat its host did not mark, and at one this device holds a message for', () => {
    const around = (chatId: string, middle: BotChatTreeChat) => [
      run('a6'),
      run('a5'),
      run('a4'),
      { ...middle, chatId },
      run('a3'),
      run('a2'),
      run('a1')
    ]
    const split = [['a6', 'a5', 'a4'], ['x'], ['a3', 'a2', 'a1']]
    expect(shown(around('x', chat('x')))).toEqual(split)
    const held = (each: BotChatTreeChat) => each.chatId === 'x'
    expect(shown(around('x', run('x')), held)).toEqual(split)
  })

  it('never folds across open and closed chats, whose times start over', () => {
    const closed = { closed: true }
    expect(
      shown([run('o3'), run('o2'), run('o1'), run('c2', 'a', closed), run('c1', 'a', closed)])
    ).toEqual([['o3', 'o2', 'o1'], ['c2'], ['c1']])
  })

  it('keeps a group open as its newest joins and its oldest leaves', () => {
    const group = (chats: BotChatTreeChat[]) => {
      const { chat: newest, olderRuns } = list(chats).found[0]!
      return { newest, runs: olderRuns! }
    }
    const first = group([run('a3', 'a', { unread: true }), run('a2'), run('a1')])
    expect(first.runs.unread).toBe(false)
    const open = withBotChatRunsToggled(new Set(), first.newest, first.runs)
    const later = group([run('a4'), run('a3', 'a', { unread: true }), run('a2')])
    expect(later.runs.unread).toBe(true)
    expect(botChatRunsOpen(open, later.runs)).toBe(true)
    const shut = withBotChatRunsToggled(open, later.newest, later.runs)
    expect(botChatRunsOpen(shut, later.runs)).toBe(false)
  })

  it('keys a group the same while any of its runs is left, and never two groups alike', () => {
    const keysOf = botChatRunKeys()
    const keys = (...ids: string[]) => {
      const hits = list(ids.map((id) => (id === 'x' ? chat(id) : run(id)))).found
      const named = keysOf(hits)
      return hits.flatMap((hit) => (hit.olderRuns ? [named.get(hit.chat.chatId)] : []))
    }
    const [upper, lower] = keys('6', '5', '4', 'x', '3', '2', '1')
    expect(upper).not.toBe(lower)
    // A run joins or leaves at either end, or from the middle.
    expect(keys('7', '6', '5', '4', 'x', '3', '2', '1')).toEqual([upper, lower])
    expect(keys('7', '6', '4', 'x', '3', '2', '1')).toEqual([upper, lower])
    expect(keys('9', '7', '6', 'x', '8', '3', '2')).toEqual([upper, lower])
    // The upper group is too small now; the lower one stays itself.
    expect(keys('9', '7', 'x', '8', '3', '2')).toEqual([lower])
    const split = keys('8', '3', '2', 'x', '0', '00', '000')
    expect(split[0]).toBe(lower)
    expect(new Set([upper, ...split]).size).toBe(3)
  })

  it('counts a group as one row of a page, and every chat past the page as older', () => {
    const group = (of: string, size: number) =>
      Array.from({ length: size }, (_, index) => run(`${of}${size - index}`, of))
    const chats = [...'abcdefghijklmnopqrst'].flatMap((of) => group(of, 5))
    expect(list(chats)).toMatchObject({ older: 60, lastStep: false })
    expect(list(chats, { steps: 1 })).toMatchObject({ older: 20, lastStep: true })
    expect(list(chats, { steps: 2 })).toMatchObject({ older: 0, lastStep: true })
  })

  it('folds nothing from a host that does not say which runs may fold', () => {
    const { chats } = BotChatTreeReadSchema.parse({
      chats: [chat('a3'), chat('a2'), { ...chat('a1'), foldableRunOf: 7 }],
      workspaceChats: {}
    })
    expect(shown(chats)).toEqual([['a3'], ['a2'], ['a1']])
  })
})
