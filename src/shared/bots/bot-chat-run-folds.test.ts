// Which runs a Chats list folds: only finished runs of one automation, by id, that follow each other.
import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { BotChatTreeReadSchema } from './bot-chat-tree-schema'
import { botChatListView } from './bot-chat-tree-view'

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
const list = (chats: BotChatTreeChat[], options: { steps?: number; query?: string } = {}) =>
  botChatListView(chats, { steps: 0, query: '', search: null, ...options })
const shown = (chats: BotChatTreeChat[]) =>
  list(chats).found.map((row) => [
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

  it('ends a group at a run that works, waits, has work under it, or is not foldable', () => {
    for (const held of [
      run('x', 'a', { live: 'replying' }),
      run('x', 'a', { live: 'needs-you' }),
      run('x', 'a', { runningTotal: 1 }),
      chat('x')
    ]) {
      expect(
        shown([run('a6'), run('a5'), run('a4'), held, run('a3'), run('a2'), run('a1')])
      ).toEqual([['a6', 'a5', 'a4'], ['x'], ['a3', 'a2', 'a1']])
    }
  })

  it('keeps its key as a newer run joins, and says when an older run is unread', () => {
    const runs = [run('a3', 'a', { unread: true }), run('a2'), run('a1')]
    expect(list(runs).found[0]!.olderRuns).toMatchObject({ key: 'a1', unread: false })
    expect(list([run('a4'), ...runs]).found[0]!.olderRuns).toMatchObject({
      key: 'a1',
      unread: true
    })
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
      chats: [chat('a3'), chat('a2'), chat('a1', { foldableRunOf: 7 as never })],
      workspaceChats: {}
    })
    expect(shown(chats)).toEqual([['a3'], ['a2'], ['a1']])
  })
})
