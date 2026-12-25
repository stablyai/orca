import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from '../bot-chat-tree'
import type { BotSidebarChatView } from '../sidebar/bot-sidebar-tree'
import {
  botChatCanHaveParent,
  botChatCanHaveSubchat,
  botChatDescendantIds,
  botChatParentCandidates,
  groupSidebarBotChatsByHierarchy,
  isSidebarChatNodeOpen,
  sanitizeBotChatParents,
  wouldCreateBotChatParentCycle
} from './bot-chat-hierarchy'

function makeChat(chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1000,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...extra
  }
}

function makeView(chat: BotChatTreeChat): BotSidebarChatView<never> {
  return {
    chat,
    foldable: false,
    open: false,
    trailing: chat.lastActiveAt > 0 ? { kind: 'time', at: chat.lastActiveAt } : null,
    lines: [],
    paging: null,
    steps: 0
  }
}

describe('bot-chat-hierarchy', () => {
  it('detects self-parenting and direct/indirect cycles', () => {
    const parents = new Map<string, string>([
      ['b', 'a'],
      ['c', 'b']
    ])
    expect(wouldCreateBotChatParentCycle('a', 'a', parents)).toBe(true)
    expect(wouldCreateBotChatParentCycle('a', 'b', parents)).toBe(true)
    expect(wouldCreateBotChatParentCycle('a', 'c', parents)).toBe(true)
    expect(wouldCreateBotChatParentCycle('d', 'c', parents)).toBe(false)
    expect(wouldCreateBotChatParentCycle('c', 'a', parents)).toBe(false)
  })

  it('sanitizes self-links, missing parents, and cycles back to top level', () => {
    const known = new Set(['a', 'b', 'c', 'd', 'e', 'f'])
    const raw = new Map<string, string>([
      ['a', 'a'],
      ['b', 'missing-parent'],
      ['c', 'd'],
      ['d', 'c'],
      ['e', 'f']
    ])
    const sanitized = sanitizeBotChatParents(known, raw)
    expect([...sanitized.entries()]).toEqual([['e', 'f']])
  })

  it('filters parent candidates to exclude self, current parent, descendants, closed chats, and runs', () => {
    const home = makeChat('home-1', { origin: 'home', title: 'Home Chat' })
    const parent = makeChat('p1', { title: 'Release Planning' })
    const child = makeChat('c1', { title: 'Update API docs', parentChatId: 'p1' })
    const grandchild = makeChat('gc1', { title: 'Sub-task', parentChatId: 'c1' })
    const sibling = makeChat('s1', { title: 'Other topic' })
    const closed = makeChat('closed-1', { closed: true })
    const run = makeChat('run-1', { run: { automationId: 'auto-1', runId: 'r-1' } })
    const unmadeOwnerHome = makeChat('no-home', { origin: 'home', title: 'Home Chat' })
    const unmadeTeammateHome = makeChat('no-home:acct-1', { title: 'Home Chat' })
    const all = [
      home,
      parent,
      child,
      grandchild,
      sibling,
      closed,
      run,
      unmadeOwnerHome,
      unmadeTeammateHome
    ]

    expect(botChatCanHaveParent(home)).toBe(false)
    expect(botChatCanHaveParent(run)).toBe(false)
    expect(botChatCanHaveParent(child)).toBe(true)

    expect(botChatCanHaveSubchat(home)).toBe(true)
    expect(botChatCanHaveSubchat(parent)).toBe(true)
    expect(botChatCanHaveSubchat(child)).toBe(true)
    expect(botChatCanHaveSubchat(closed)).toBe(false)
    expect(botChatCanHaveSubchat(run)).toBe(false)
    expect(botChatCanHaveSubchat(makeChat(''))).toBe(false)
    expect(botChatCanHaveSubchat(makeChat('no-home'))).toBe(false)
    expect(botChatCanHaveSubchat(makeChat('no-home:acct-1'))).toBe(false)

    expect([...botChatDescendantIds('p1', all)].sort()).toEqual(['c1', 'gc1'])
    expect(botChatParentCandidates(child, all).map((c) => c.chatId)).toEqual(['home-1', 's1'])
    expect(botChatParentCandidates(parent, all).map((c) => c.chatId)).toEqual(['home-1', 's1'])
    expect(botChatParentCandidates(home, all)).toEqual([])
  })

  it('groups sidebar views into a stable hierarchy and rolls up descendant unread/waiting/running state', () => {
    const home = makeView(makeChat('home', { origin: 'home', lastActiveAt: 100 }))
    const parent = makeView(makeChat('plan', { title: 'Release Planning', lastActiveAt: 200 }))
    const unrelated = makeView(makeChat('other', { title: 'Other', lastActiveAt: 500 }))
    const child1 = makeView(
      makeChat('task1', {
        title: 'Update API docs',
        parentChatId: 'plan',
        lastActiveAt: 900,
        unread: true
      })
    )
    const child2 = makeView(
      makeChat('task2', {
        title: 'Fix request routing',
        parentChatId: 'plan',
        lastActiveAt: 800,
        live: 'replying'
      })
    )
    const grandchild = makeView(
      makeChat('sub1', {
        title: 'Nested follow-up',
        parentChatId: 'task2',
        lastActiveAt: 950,
        live: 'needs-you'
      })
    )
    const orphan = makeView(
      makeChat('orphan', {
        title: 'Orphan',
        parentChatId: 'deleted-parent',
        lastActiveAt: 150
      })
    )

    const roots = groupSidebarBotChatsByHierarchy([
      home,
      child1,
      child2,
      grandchild,
      unrelated,
      parent,
      orphan
    ])

    // Top-level order stays stable regardless of child activity; orphan degrades safely to top level.
    expect(roots.map((n) => n.view.chat.chatId)).toEqual(['home', 'other', 'plan', 'orphan'])

    const planNode = roots.find((n) => n.view.chat.chatId === 'plan')!
    expect(planNode.children.map((n) => n.view.chat.chatId)).toEqual(['task1', 'task2'])
    expect(planNode.children[1]!.children.map((n) => n.view.chat.chatId)).toEqual(['sub1'])
    expect(planNode.descendantCount).toBe(3)
    expect(planNode.descendantUnread).toBe(true)
    expect(planNode.descendantRunning).toBe(1)
    expect(planNode.descendantWaiting).toBe(1)
    expect(planNode.subtreeLastActiveAt).toBe(950)

    // Default expansion for parent with children is open; explicit folded collapses it.
    expect(isSidebarChatNodeOpen(planNode, undefined)).toBe(true)
    expect(isSidebarChatNodeOpen(planNode, 'folded')).toBe(false)
    expect(isSidebarChatNodeOpen(planNode, 'open')).toBe(true)
    // Leaf chats preserve existing default (closed when view.open is false).
    expect(isSidebarChatNodeOpen(roots[0]!, undefined)).toBe(false)
  })
})
