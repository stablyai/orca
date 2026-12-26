// How pinned chats list for one reader: above the rest, and nowhere else.
import { expect, it } from 'vitest'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import { withBotChatPins } from './bot-chat-pins'
import { botChatListView } from '../chat-tree/bot-chat-tree-view'

const chat = (chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
  chatId,
  title: chatId,
  origin: 'side',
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
const home = chat('home', { origin: 'home' })
const mate = { accountId: 'mate', name: 'Mate' }
const list = (
  chats: BotChatTreeChat[],
  options: Partial<Parameters<typeof botChatListView>[1]> = {}
) => {
  const view = botChatListView(chats, { steps: 0, query: '', search: null, ...options })
  return {
    pinned: view.pinned.map((row) => row.chat.chatId),
    found: view.found.map((row) => [
      row.chat.chatId,
      ...(row.olderRuns?.chats.map((older) => older.chatId) ?? [])
    ]),
    older: view.older
  }
}

it('lists a pinned chat once, above the list and outside its pages, and a pinned run outside its fold', () => {
  const run = (id: string, extra = {}) => chat(id, { foldableRunOf: 'a', ...extra })
  const runs = [run('r4'), run('r3', { pinned: true }), run('r2'), run('r1')]
  const rest = Array.from({ length: 9 }, (_, index) => chat(`c${index}`))
  expect(list([home, ...runs, ...rest, chat('old', { pinned: true, closed: true })])).toEqual({
    pinned: ['r3', 'old'],
    found: [['home'], ['r4', 'r2', 'r1'], ['c0'], ['c1'], ['c2'], ['c3'], ['c4'], ['c5']],
    older: 3
  })
})

it('keeps a pinned chat of another person listed under a person filter, and folds it into a search', () => {
  const theirs = chat('theirs', { person: mate, pinned: true })
  const mine = chat('mine')
  const pick = { kind: 'owner' } as const
  expect(list([home, theirs, mine], { pick })).toMatchObject({
    pinned: ['theirs'],
    found: [['home'], ['mine']]
  })
  // Their only chat is pinned, so the list never says they have none.
  const noneFromMate = (chats: BotChatTreeChat[]) =>
    botChatListView(chats, {
      steps: 0,
      query: '',
      search: null,
      pick: { kind: 'person', person: mate }
    }).noneFromPick
  expect(noneFromMate([home, theirs])).toBe(false)
  expect(noneFromMate([home, mine])).toBe(true)
  const hits = [{ chat: theirs, matches: null }]
  const search = { hits, more: 0, pending: false, failed: false }
  expect(list([home, theirs], { query: 'th', search })).toMatchObject({
    pinned: [],
    found: [['theirs']]
  })
})

it('offers no pin on a live Home, anyone’s, or on a terminal run', () => {
  const chats = [
    home,
    chat('mate-home', { homeOf: 'Mate' }),
    chat('run', { origin: 'automation', run: { automationId: 'a', runId: 'r' } }),
    chat('side'),
    chat('kept')
  ]
  const bot = { chatPins: { owner: ['home', 'mate-home', 'run', 'kept'] } }
  expect(withBotChatPins({ chats }, bot, 'owner').chats.map((each) => each.pinned)).toEqual([
    undefined,
    undefined,
    undefined,
    false,
    true
  ])
})
