import { describe, expect, it } from 'vitest'
import { BotSchema } from '../../bot-types'
import {
  BOT_MAX_SHARES,
  BOT_SHARES_FULL,
  BotSharesSchema,
  withBotShareInvites,
  withBotShareResolved,
  type BotShare
} from './bot-team-shares'
import {
  botViewOnlyFor,
  withBotInvitesOn,
  withBotShareListEdited,
  withBotShareListResolved
} from './bot-view-only-shares'
import { splitBotShares, withStoredBotShares } from './bot-share-store'
import { makeTestBot } from '../core/bot.test-fixture'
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
})

describe('the view-only list', () => {
  const viewer: BotShare = {
    kind: 'account',
    shareId: 'v',
    accountId: 'acct-alice',
    email: 'alice@example.com',
    addedAt: 1
  }

  it('keeps a person on one list, and both lists under the one cap', () => {
    const viewing = withBotInvitesOn({}, 'viewOnlyShares', ['alice@example.com'], mint)
    expect(viewing.shares).toBeUndefined()
    expect(viewing.viewOnlyShares).toHaveLength(1)
    expect(withBotInvitesOn(viewing, 'shares', ['Alice@example.com'], mint).shares).toEqual([])
    const rest = Array.from({ length: BOT_MAX_SHARES }, (_, index) => `p${index}@example.com`)
    expect(() => withBotInvitesOn(viewing, 'shares', rest, mint)).toThrow(BOT_SHARES_FULL)

    // An invite whose account already has full access: what they had stays.
    const both = { shares: [{ ...viewer, shareId: 'f' }], viewOnlyShares: [invite] }
    expect(withBotShareListResolved(both, resolved)).toEqual({ viewOnlyShares: [] })
    const joined = withBotShareListResolved({ viewOnlyShares: [invite] }, resolved)
    expect(joined).toMatchObject({ viewOnlyShares: [{ kind: 'account', shareId: 'a' }] })
    expect(joined?.shares).toBeUndefined()
    expect(withBotShareListEdited(both, 'gone', () => [])).toEqual({})
  })

  it('is saved beside the shares, where an older Orca finds nobody, and reads back the same', () => {
    const bot = makeTestBot({ viewOnlyShares: [viewer], sharePage: { automations: true } })
    const { records, store } = splitBotShares([bot], undefined)
    // All an older Orca reads: the record, and its entry's `shares`.
    expect(JSON.stringify(records)).not.toContain('acct-alice')
    expect(store?.[bot.id]).toMatchObject({ shares: [] })
    expect(withStoredBotShares(records[0]!, store)).toEqual(bot)
  })

  it('gives an unreadable list to nobody and never loses it, and full access wins over both', () => {
    const bot = makeTestBot()
    const saved = { [bot.id]: { shares: [], viewOnlyShares: { v: 2 }, sharePage: 'all' } }
    const read = withStoredBotShares(bot, saved)
    expect(read).toEqual(bot)
    expect(splitBotShares([read], saved).store?.[bot.id]).toMatchObject({
      viewOnlyShares: { v: 2 }
    })

    expect(botViewOnlyFor({ viewOnlyShares: [viewer] }, 'acct-alice')).toBe(true)
    expect(botViewOnlyFor({ shares: [viewer], viewOnlyShares: [viewer] }, 'acct-alice')).toBe(false)
    const twice = { [bot.id]: { shares: [viewer], viewOnlyShares: [viewer] } }
    expect(withStoredBotShares(bot, twice)).toEqual({ ...bot, shares: [viewer] })
  })

  it('never reads a share through the team an older Orca left a View only person, and saving drops it', () => {
    const bot = makeTestBot()
    const throughTeam: BotShare = { ...viewer, shareId: 'team-key-alice' }
    const bob: BotShare = {
      ...viewer,
      shareId: 'team-key-bob',
      accountId: 'acct-bob',
      email: 'bob@example.com'
    }
    // By account, whatever the address, and by the address of an invite nobody answered yet.
    for (const viewing of [{ ...viewer, email: 'home@example.com' }, invite]) {
      const left = { [bot.id]: { shares: [throughTeam, bob], viewOnlyShares: [viewing] } }
      const read = withStoredBotShares(bot, left)
      expect(read).toEqual({ ...bot, shares: [bob], viewOnlyShares: [viewing] })
      expect(splitBotShares([read], left).store).toEqual({
        [bot.id]: { shares: [bob], viewOnlyShares: [viewing] }
      })
    }

    // Added by hand since: no longer View only, so what the team gave stays.
    const shares = [invite, throughTeam]
    const byHand = { [bot.id]: { shares, viewOnlyShares: [viewer] } }
    expect(withStoredBotShares(bot, byHand)).toEqual({ ...bot, shares })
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
