import { describe, expect, it } from 'vitest'
import {
  BOT_CHAT_AUTO_ARCHIVE_CHOICES,
  botChatArchiveOrEmpty,
  botChatAutoArchiveIdleMs,
  canArchiveBotChat,
  isBotChatArchived,
  parseBotChatArchive,
  saveBotChatArchived,
  withBotChatArchive,
  withBotChatRestored,
  type BotChatArchive,
  type BotChatArchiveStore,
  type BotChatAutoArchiveView
} from './bot-chat-archive'
import { botChatFoldKey, type BotChatTreeChat, type BotChatTreeWorker } from './bot-chat-tree'

function chat(chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  const running = extra.running ?? []
  const finished = extra.finished ?? []
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    running,
    runningTotal: running.length,
    finished,
    finishedTotal: finished.length,
    failedTotal: 0,
    ...extra
  }
}

function archivedAt(target: BotChatTreeChat, hostId = 'host-a', botId = 'bot-a'): BotChatArchive {
  return { [botChatFoldKey(hostId, botId, target.chatId)]: target.lastActiveAt }
}

describe('bot chat archive', () => {
  it('scopes one chat id by host and bot', () => {
    const target = chat('same')
    const entries = withBotChatArchive({}, 'host-a', 'bot-a', target, true)

    expect(isBotChatArchived(entries, 'host-a', 'bot-a', target)).toBe(true)
    expect(isBotChatArchived(entries, 'host-b', 'bot-a', target)).toBe(false)
    expect(isBotChatArchived(entries, 'host-a', 'bot-b', target)).toBe(false)
  })

  it('hides at the stored watermark and returns on newer settled activity', () => {
    const target = chat('settled')
    const entries = archivedAt(target)

    expect(isBotChatArchived(entries, 'host-a', 'bot-a', target)).toBe(true)
    expect(isBotChatArchived(entries, 'host-a', 'bot-a', { ...target, lastActiveAt: 99 })).toBe(
      true
    )
    expect(isBotChatArchived(entries, 'host-a', 'bot-a', { ...target, lastActiveAt: 101 })).toBe(
      false
    )
  })

  it.each([
    ['home', chat('home', { origin: 'home' })],
    ["another person's home", chat('their-home', { homeOf: 'Sam' })],
    ['replying', chat('replying', { live: 'replying' })],
    ['needs you', chat('needs-you', { live: 'needs-you' })],
    ['unread', chat('unread', { unread: true })],
    ['unseen', chat('unseen', { unseen: true })],
    [
      'running',
      chat('running', {
        running: [
          { key: 'w', title: 'worker', state: 'running', startedAt: 1 },
          { key: 'waiting', title: 'waiting', state: 'needs-you', startedAt: 1 }
        ],
        runningTotal: 2
      })
    ],
    ['terminal run', chat('run', { run: { automationId: 'automation', runId: 'run' } })]
  ])('never hides a %s row', (_name, target) => {
    const entries = archivedAt(target)

    expect(canArchiveBotChat(target)).toBe(false)
    expect(isBotChatArchived(entries, 'host-a', 'bot-a', target)).toBe(false)
    const empty: BotChatArchive = {}
    expect(withBotChatArchive(empty, 'host-a', 'bot-a', target, true)).toBe(empty)
  })

  it('restores only the exact key and leaves redundant writes unchanged', () => {
    const target = chat('target')
    const other = chat('other')
    const entries = {
      ...archivedAt(target),
      ...archivedAt(other, 'host-a', 'bot-a'),
      ...archivedAt(target, 'host-b', 'bot-a'),
      ...archivedAt(target, 'host-a', 'bot-b')
    }
    const restored = withBotChatArchive(entries, 'host-a', 'bot-a', target, false)

    expect(restored).toEqual({
      [botChatFoldKey('host-a', 'bot-a', 'other')]: other.lastActiveAt,
      [botChatFoldKey('host-b', 'bot-a', 'target')]: target.lastActiveAt,
      [botChatFoldKey('host-a', 'bot-b', 'target')]: target.lastActiveAt
    })
    expect(entries[botChatFoldKey('host-a', 'bot-a', 'target')]).toBe(target.lastActiveAt)

    const archived = withBotChatArchive({}, 'host-a', 'bot-a', target, true)
    expect(withBotChatArchive(archived, 'host-a', 'bot-a', target, true)).toBe(archived)
    expect(withBotChatArchive(archived, 'host-a', 'bot-a', other, false)).toBe(archived)
  })

  it('rejects malformed persisted input so callers fail open', () => {
    expect(parseBotChatArchive({ 'host\u0000bot\u0000chat': 100 })).toEqual({
      'host\u0000bot\u0000chat': 100
    })
    expect(parseBotChatArchive(null)).toBeNull()
    expect(parseBotChatArchive([])).toBeNull()
    expect(parseBotChatArchive({ chat: Number.NaN })).toBeNull()
    expect(parseBotChatArchive({ chat: Number.POSITIVE_INFINITY })).toBeNull()
    expect(parseBotChatArchive({ chat: '100' })).toBeNull()
    expect(parseBotChatArchive({ chat: { at: 100 } })).toBeNull()
    expect(botChatArchiveOrEmpty({ chat: Number.NaN })).toEqual({})
    expect(botChatArchiveOrEmpty({ chat: 100 })).toEqual({ chat: 100 })
  })
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function autoView(
  idleMs: number,
  now: number,
  extra: Partial<BotChatAutoArchiveView> = {}
): BotChatAutoArchiveView {
  return { idleMs, now, restored: {}, onScreenSessionIds: [], ...extra }
}

describe('bot chat auto-archive', () => {
  it('is off by default and for anything unknown', () => {
    expect(BOT_CHAT_AUTO_ARCHIVE_CHOICES[0]).toBe('off')
    expect(botChatAutoArchiveIdleMs('off')).toBe(0)
    expect(botChatAutoArchiveIdleMs(undefined)).toBe(0)
    expect(botChatAutoArchiveIdleMs('15m')).toBe(0)
    expect(botChatAutoArchiveIdleMs(30)).toBe(0)
    const target = chat('idle', { lastActiveAt: 0 })
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(0, 365 * 24 * HOUR))).toBe(
      false
    )
  })

  it.each([
    ['30m', 30 * MINUTE],
    ['2h', 2 * HOUR],
    ['24h', 24 * HOUR],
    ['7d', 7 * 24 * HOUR]
  ])('archives a finished chat once it has been idle for %s', (choice, windowMs) => {
    const idleMs = botChatAutoArchiveIdleMs(choice)
    expect(idleMs).toBe(windowMs)
    const target = chat('idle', { lastActiveAt: 1_000 })

    expect(
      isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(idleMs, 1_000 + windowMs - 1))
    ).toBe(false)
    expect(
      isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(idleMs, 1_000 + windowMs))
    ).toBe(true)
  })

  it('never archives the chat on screen, by its id or its live session', () => {
    const target = chat('shown', { lastActiveAt: 0, liveSessionId: 'after-clear' })
    const now = 3 * HOUR

    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, now))).toBe(true)
    expect(
      isBotChatArchived(
        {},
        'host-a',
        'bot-a',
        target,
        autoView(HOUR, now, { onScreenSessionIds: ['shown'] })
      )
    ).toBe(false)
    expect(
      isBotChatArchived(
        {},
        'host-a',
        'bot-a',
        target,
        autoView(HOUR, now, { onScreenSessionIds: ['after-clear'] })
      )
    ).toBe(false)
    expect(
      isBotChatArchived(
        {},
        'host-a',
        'bot-a',
        target,
        autoView(HOUR, now, { onScreenSessionIds: ['other'] })
      )
    ).toBe(true)
  })

  it.each([
    ['home', chat('home', { origin: 'home', lastActiveAt: 0 })],
    ["another person's home", chat('their-home', { homeOf: 'Sam', lastActiveAt: 0 })],
    ['replying', chat('replying', { live: 'replying', lastActiveAt: 0 })],
    ['needs you', chat('needs-you', { live: 'needs-you', lastActiveAt: 0 })],
    [
      'unsettled worker',
      chat('running', {
        lastActiveAt: 0,
        running: [{ key: 'w', title: 'worker', state: 'running', startedAt: 0 }]
      })
    ],
    [
      'terminal run',
      chat('run', { lastActiveAt: 0, run: { automationId: 'automation', runId: 'run' } })
    ]
  ])('never auto-archives a %s row', (_name, target) => {
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, 30 * 24 * HOUR))).toBe(
      false
    )
  })

  it.each([
    ['unread', chat('unread', { unread: true, lastActiveAt: 0 })],
    ['unseen', chat('unseen', { unseen: true, lastActiveAt: 0 })]
  ])(
    'auto-archives a finished %s row once idle, which manual archive never hides',
    (_name, target) => {
      expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, HOUR - 1))).toBe(false)
      expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, HOUR))).toBe(true)
      expect(isBotChatArchived(archivedAt(target), 'host-a', 'bot-a', target)).toBe(false)
      expect(
        isBotChatArchived(
          {},
          'host-a',
          'bot-a',
          target,
          autoView(HOUR, HOUR, { onScreenSessionIds: [target.chatId] })
        )
      ).toBe(false)
    }
  )

  it('brings a chat back on new activity until it idles again', () => {
    const target = chat('busy', { lastActiveAt: 0 })
    const view = autoView(HOUR, 2 * HOUR)
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, view)).toBe(true)

    const active = { ...target, lastActiveAt: 2 * HOUR - MINUTE }
    expect(isBotChatArchived({}, 'host-a', 'bot-a', active, view)).toBe(false)
    expect(isBotChatArchived({}, 'host-a', 'bot-a', active, autoView(HOUR, 3 * HOUR))).toBe(true)
  })

  it('waits a full idle window after its last worker settles', () => {
    const settledAt = 2 * HOUR
    const worker = (extra: Partial<BotChatTreeWorker>): BotChatTreeWorker => ({
      key: 'w',
      title: 'worker',
      state: 'done',
      startedAt: 0,
      settledAt,
      ...extra
    })
    const target = chat('worked', { lastActiveAt: 0, finished: [worker({})] })

    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, settledAt))).toBe(false)
    expect(
      isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, settledAt + HOUR - 1))
    ).toBe(false)
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, settledAt + HOUR))).toBe(
      true
    )
    // A stand-in completion time dates nothing.
    const undated = chat('undated', {
      lastActiveAt: 0,
      finished: [worker({ settledUndated: true })]
    })
    expect(isBotChatArchived({}, 'host-a', 'bot-a', undated, autoView(HOUR, settledAt))).toBe(true)
    // A dated finish past the shown page still counts through the host's aggregate.
    const unshown = { ...undated, finishedSettledAt: settledAt }
    expect(isBotChatArchived({}, 'host-a', 'bot-a', unshown, autoView(HOUR, settledAt))).toBe(false)
  })

  it('keeps a restored chat in Active for a full idle window after the restore', () => {
    const target = chat('restored', { lastActiveAt: 0 })
    const restoredAt = 5 * HOUR
    const restored = withBotChatRestored({}, 'host-a', 'bot-a', target, restoredAt)
    const view = (now: number): BotChatAutoArchiveView => autoView(HOUR, now, { restored })

    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, autoView(HOUR, restoredAt))).toBe(true)
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, view(restoredAt))).toBe(false)
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, view(restoredAt + HOUR - 1))).toBe(
      false
    )
    expect(isBotChatArchived({}, 'host-a', 'bot-a', target, view(restoredAt + HOUR))).toBe(true)
    // The restore mark is scoped like the archive and only holds back that one chat.
    expect(isBotChatArchived({}, 'host-b', 'bot-a', target, view(restoredAt))).toBe(true)
  })

  it('archiving clears a restore mark, and old marks drop out on the next restore', () => {
    const target = chat('target')
    const other = chat('other')
    const marked = withBotChatRestored({}, 'host-a', 'bot-a', other, 0)
    expect(withBotChatRestored(marked, 'host-a', 'bot-a', other, 0)).toBe(marked)
    expect(withBotChatRestored(marked, 'host-a', 'bot-a', other, null)).toEqual({})
    expect(withBotChatRestored(marked, 'host-a', 'bot-a', target, null)).toBe(marked)

    const later = withBotChatRestored(marked, 'host-a', 'bot-a', target, 8 * 24 * HOUR)
    expect(later).toEqual({ [botChatFoldKey('host-a', 'bot-a', 'target')]: 8 * 24 * HOUR })
  })

  it('keeps manual archive working whatever the idle window', () => {
    const target = chat('manual')
    expect(isBotChatArchived(archivedAt(target), 'host-a', 'bot-a', target, autoView(0, 0))).toBe(
      true
    )
    expect(
      isBotChatArchived(archivedAt(target), 'host-a', 'bot-a', target, autoView(HOUR, 0))
    ).toBe(true)
  })

  it('writes the restore mark before un-archiving, and keeps the chat archived if it fails', () => {
    const target = chat('target', { lastActiveAt: 0 })
    const writes: string[] = []
    const store = (name: string, initial: BotChatArchive, ok: () => boolean) => {
      const box = { value: initial }
      const each: BotChatArchiveStore = {
        fresh: () => box.value,
        write: (next) => {
          writes.push(name)
          if (!ok()) {
            return false
          }
          box.value = next
          return true
        }
      }
      return { box, each }
    }
    const restoredAt = 5 * HOUR
    const view = (restored: BotChatArchive): BotChatAutoArchiveView =>
      autoView(HOUR, restoredAt, { restored })

    const archive = store('archive', archivedAt(target), () => true)
    const failing = store('restored', {}, () => false)
    const stores = { archive: archive.each, restored: failing.each }
    saveBotChatArchived(stores, 'host-a', 'bot-a', target, false, restoredAt)
    expect(writes).toEqual(['restored'])
    expect(archive.box.value).toEqual(archivedAt(target))
    expect(isBotChatArchived(archive.box.value, 'host-a', 'bot-a', target, view({}))).toBe(true)

    writes.length = 0
    const restored = store('restored', {}, () => true)
    stores.restored = restored.each
    saveBotChatArchived(stores, 'host-a', 'bot-a', target, false, restoredAt)
    expect(writes).toEqual(['restored', 'archive'])
    expect(archive.box.value).toEqual({})
    expect(
      isBotChatArchived(archive.box.value, 'host-a', 'bot-a', target, view(restored.box.value))
    ).toBe(false)

    // A failed archive write leaves the restore mark alone.
    writes.length = 0
    const refusing = store('archive', {}, () => false)
    stores.archive = refusing.each
    saveBotChatArchived(stores, 'host-a', 'bot-a', target, true, restoredAt)
    expect(writes).toEqual(['archive'])
    expect(restored.box.value).toEqual(
      withBotChatRestored({}, 'host-a', 'bot-a', target, restoredAt)
    )
  })
})
