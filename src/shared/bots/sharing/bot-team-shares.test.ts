import { describe, expect, it } from 'vitest'
import { BotSchema } from '../../bot-types'
import {
  BOT_MAX_SHARES,
  BOT_SHARES_FULL,
  BotSharesSchema,
  savedBotShare,
  withBotShareInvites,
  withBotShareRenewed,
  withBotShareResolved,
  type BotShare
} from './bot-team-shares'
import { assertMembersKept, splitBotShares, withStoredBotShares } from './bot-share-store'
import {
  automationActsFor,
  botHome,
  botHomeAgent,
  withBotHome,
  withUnrecordedBotHomeAgents
} from '../chats/bot-home-of'

let next = 0
const mint = () => ({ shareId: `share-${++next}`, addedAt: 1 })

const invite: BotShare = { kind: 'invite', shareId: 'a', email: 'alice@example.com', addedAt: 1 }
const resolved = {
  shareId: 'a',
  email: 'Alice@Example.com ',
  accountId: 'acct-alice',
  name: 'Alice'
}

describe('bot share list', () => {
  it('adds each new email once, normalized, and refuses past the cap', () => {
    const shares = withBotShareInvites([invite], [' ALICE@example.com', 'Bob@Example.com'], mint)
    expect(shares.map((share) => share.email)).toEqual(['alice@example.com', 'bob@example.com'])
    const full = Array.from({ length: BOT_MAX_SHARES }, (_, index) => `p${index}@example.com`)
    expect(() => withBotShareInvites([invite], full, mint)).toThrow(BOT_SHARES_FULL)
  })

  it('resolves an invite to its account under the same share id, and a repeat writes nothing', () => {
    const once = withBotShareResolved([invite], resolved)
    expect(once).toEqual([
      {
        kind: 'account',
        shareId: 'a',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        unemailed: true
      }
    ])
    expect(withBotShareResolved(once!, resolved)).toBe(once)
  })

  it('never brings back a removed invite or resolves another email or account', () => {
    expect(withBotShareResolved([], resolved)).toBeNull()
    expect(withBotShareResolved([invite], { ...resolved, email: 'eve@example.com' })).toBeNull()
    const account = withBotShareResolved([invite], resolved)!
    expect(withBotShareResolved(account, { ...resolved, accountId: 'acct-eve' })).toBeNull()
  })

  it('reads a saved list entry by entry, and a list that is not one as unset, never losing the bot', () => {
    expect(BotSharesSchema.parse([invite, { kind: 'team', shareId: 'c' }])).toEqual([invite])
    expect(BotSchema.shape.shares.parse(null)).toBeUndefined()
    expect(BotSchema.shape.shares.parse({ kind: 'invite' })).toBeUndefined()
  })

  it('saves a Member so that an Orca from before levels gives them nothing, and reads them back', () => {
    const member: BotShare = { ...withBotShareResolved([invite], resolved)![0]!, level: 'member' }
    const asked: BotShare = { ...invite, shareId: 'b', email: 'bob@example.com', level: 'member' }
    const admin: BotShare = { ...invite, shareId: 'c', email: 'cleo@example.com' }
    const bot = { ...BotSchema.parse(OLD_BOT_FILE), shares: [member, asked, admin] }
    const { records, store } = JSON.parse(JSON.stringify(splitBotShares([bot], undefined)))
    // Any row an older Orca knows, 'account' or 'invite', gives everything there.
    expect(store['bot-1'].shares.map((row: { kind: string }) => row.kind)).toEqual([
      'member',
      'member-invite',
      'invite'
    ])
    expect(withStoredBotShares(records[0], store).shares).toEqual(bot.shares)

    // Where the record keeps them, an older Orca would lose a Member: none is saved there.
    const unreadable = { 'bot-1': 'not an entry' }
    expect(() => assertMembersKept({ ...bot, shares: [admin] }, bot, unreadable)).toThrow()
    expect(() => assertMembersKept(bot, bot, unreadable)).not.toThrow()
    expect(() => assertMembersKept(undefined, bot, store)).not.toThrow()
  })

  it('keeps the level from invite to account, and the higher one when asked twice', () => {
    const asked: BotShare = { ...invite, level: 'member' }
    const [account] = withBotShareResolved([asked], resolved)!
    expect(account).toMatchObject({ kind: 'account', level: 'member' })
    // Another address of Alice's.
    const other: BotShare = { ...invite, shareId: 'b', email: 'al@example.com', level: 'admin' }
    const twice = { ...resolved, shareId: 'b', email: 'al@example.com' }
    expect(withBotShareResolved([account!, other], twice)).toEqual([{ ...account, level: 'admin' }])
    expect(withBotShareResolved([account!, { ...other, level: 'member' }], twice)).toEqual([
      account
    ])
    // Share again names the level a declined row has, so it stays.
    const declined = { ...account!, declinedAt: 2 }
    expect(withBotShareResolved([declined, other], twice)).toEqual([declined])
    // Saved without one before levels, a renewed row is a Member's: an older Orca gives it nothing.
    const { level: _level, ...older } = declined
    const [renewed] = withBotShareRenewed([older], older.shareId, () => ({
      shareId: 'renewed',
      addedAt: 3
    }))
    expect(savedBotShare(renewed!)).toMatchObject({ shareId: 'renewed', kind: 'member' })
    // An Admin's invite leaves somebody from the team, and what they answered, as they were.
    const fromTeam = { ...account!, shareId: 'team-key-alice', level: undefined, acceptedAt: 2 }
    const byAdmin = { name: 'Ben', email: 'ben@example.com' }
    const invited: BotShare = { ...other, level: 'member', addedBy: byAdmin }
    expect(withBotShareResolved([fromTeam, invited], twice)).toEqual([fromTeam])
  })

  it('reads one row for a person an older Orca gave a second one, the owner’s choice over the team’s', () => {
    const bot = BotSchema.parse(OLD_BOT_FILE)
    const account = { kind: 'account', accountId: 'acct-alice', email: 'a@example.com', addedAt: 1 }
    const fromTeam = { ...account, shareId: 'team-key-alice' }
    for (const shareId of ['team-key-alice', 'by-hand']) {
      const member = { ...account, kind: 'member', shareId }
      for (const shares of [
        [fromTeam, member],
        [member, fromTeam],
        [{ ...account, shareId: 'again' }, member]
      ]) {
        const read = withStoredBotShares(bot, { 'bot-1': { shares } })
        expect(read.shares).toEqual([{ ...account, shareId, level: 'member' }])
        expect(splitBotShares([read], { 'bot-1': { shares } }).store).toEqual({
          'bot-1': { shares: [member] }
        })
      }
    }
  })

  it('gives nothing by a level it doesn’t know, and keeps the row as it is', () => {
    const rows = [
      { ...invite, level: 'somebody-new' },
      { ...invite, shareId: 'team-old-key-alice', level: null }
    ]
    const read = withStoredBotShares(BotSchema.parse(OLD_BOT_FILE), { 'bot-1': { shares: rows } })
    expect(read.shares).toBeUndefined()
    expect(splitBotShares([read], { 'bot-1': { shares: rows } }).store).toEqual({
      'bot-1': { shares: rows }
    })
  })
})

// An agent's file as an Orca before per-person Homes wrote it: no Home pointer on any share.
const OLD_BOT_FILE = {
  id: 'bot-1',
  name: 'Reviewer',
  hostId: 'local',
  folder: 'reviewer',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: 'owner-home',
  shares: [
    {
      kind: 'account',
      shareId: 'share-alice',
      accountId: 'acct-alice',
      name: 'Alice',
      email: 'alice@example.com',
      addedAt: 1,
      acceptedAt: 2
    }
  ],
  createdAt: 1,
  updatedAt: 1
}
const ALICE = { accountId: 'acct-alice' }

describe('a Home Chat for each person, as the bot file keeps them', () => {
  it('reads an older bot file unchanged: the owner’s Home where it was, no teammate Home yet', () => {
    const bot = BotSchema.parse(OLD_BOT_FILE)
    expect(bot.chatSessionId).toBe('owner-home')
    expect(botHome(bot, 'owner')).toBe('owner-home')
    expect(botHome(bot, ALICE)).toBeNull()
    expect(bot.shares).toEqual(OLD_BOT_FILE.shares)
  })

  it('trusts a teammate Home’s agent only while it names the current Home', () => {
    const bot = BotSchema.parse(OLD_BOT_FILE)
    const home = withBotHome(bot, ALICE, { sessionId: 'alice-home', agent: 'codex' })
    const read = BotSchema.parse(JSON.parse(JSON.stringify({ ...bot, ...home })))
    expect(botHomeAgent(read, ALICE)).toBe('codex')
    // An older host moves the pointer and keeps the field it doesn't know as stored.
    const moved = {
      ...read,
      shares: read.shares?.map((share) =>
        share.kind === 'account' ? { ...share, homeSessionId: 'alice-next' } : share
      )
    }
    expect(botHomeAgent(moved, ALICE)).toBeUndefined()
  })

  it('stamps unrecorded owner and usable teammate Homes without overwriting recorded ones or touching declined shares', () => {
    const bot = BotSchema.parse({
      ...OLD_BOT_FILE,
      shares: [
        { ...OLD_BOT_FILE.shares[0], homeSessionId: 'alice-home' },
        {
          kind: 'account',
          shareId: 'share-bo',
          accountId: 'acct-bo',
          name: 'Bo',
          email: 'bo@example.com',
          addedAt: 1,
          acceptedAt: 2,
          homeSessionId: 'bo-home',
          homeAgent: { sessionId: 'bo-home', agent: 'claude' }
        },
        {
          kind: 'account',
          shareId: 'share-dec',
          accountId: 'acct-dec',
          name: 'Dec',
          email: 'dec@example.com',
          addedAt: 1,
          declinedAt: 3,
          homeSessionId: 'dec-home'
        }
      ]
    })
    const stamped = withUnrecordedBotHomeAgents(bot, 'codex')
    expect(botHomeAgent(stamped, 'owner')).toBe('codex')
    expect(botHomeAgent(stamped, ALICE)).toBe('codex')
    expect(botHomeAgent(stamped, { accountId: 'acct-bo' })).toBe('claude')
    expect(stamped.shares?.[2]).toEqual(bot.shares?.[2])
    expect(withUnrecordedBotHomeAgents(stamped, 'gemini')).toBe(stamped)
    const noOwnerHome = BotSchema.parse({ ...OLD_BOT_FILE, chatSessionId: null })
    expect(withUnrecordedBotHomeAgents(noOwnerHome, 'codex')).toBe(noOwnerHome)
  })

  it('never writes a Home for a removed or declined share, leaving the list as it was', () => {
    const bot = BotSchema.parse(OLD_BOT_FILE)
    const removed = { ...bot, shares: [] }
    expect(() => withBotHome(removed, ALICE, { sessionId: 'alice-home', agent: 'codex' })).toThrow(
      'bot_not_shared'
    )
    expect(removed.shares).toEqual([])
    const declined = BotSchema.parse({
      ...OLD_BOT_FILE,
      shares: [{ ...OLD_BOT_FILE.shares[0], acceptedAt: undefined, declinedAt: 3 }]
    })
    expect(() => withBotHome(declined, ALICE, { sessionId: 'alice-home', agent: 'codex' })).toThrow(
      'bot_not_shared'
    )
    expect(
      botHome(
        { ...declined, ...withBotHome(declined, 'owner', { sessionId: 'x', agent: 'codex' }) },
        ALICE
      )
    ).toBeNull()
  })

  it('an automation saved before stamping acts for the owner; a stamped one never does', () => {
    const bot = BotSchema.parse(OLD_BOT_FILE)
    expect(automationActsFor(bot, {})).toEqual([{ kind: 'owner' }])
    // Removed since: still that member, by id alone, never the owner.
    expect(automationActsFor({ shares: [] }, { home: 'acct-alice' })).toEqual([
      { kind: 'person', source: 'orca', userId: 'acct-alice', workspaceId: null, role: 'member' }
    ])
  })
})
