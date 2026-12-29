import { describe, expect, it } from 'vitest'
import type { Bot } from '../../bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { isBotHomeSafetyStop } from './bot-home-recovery'

const OWNER_HOME = 'owner-home'
const MATE_HOME = 'mate-home'
const BOT: Bot = {
  id: 'bot-1',
  name: 'Atlas',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'atlas',
  folderWorkspaceId: 'home-1',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  shares: [
    {
      kind: 'account',
      shareId: 'share-1',
      accountId: 'acct-mate',
      name: 'Maya',
      email: 'maya@example.com',
      addedAt: 1,
      homeSessionId: MATE_HOME
    }
  ],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: OWNER_HOME,
  createdAt: 1,
  updatedAt: 1
}

describe('isBotHomeSafetyStop', () => {
  it('offers recovery for a safety stop in the owner or a teammate Home', () => {
    expect(isBotHomeSafetyStop(BOT, OWNER_HOME, 'providerSafetyStopped')).toBe(true)
    expect(isBotHomeSafetyStop(BOT, MATE_HOME, 'providerSafetyStopped')).toBe(true)
  })

  it('keeps recovery off side chats, other failures and unrelated chats', () => {
    expect(isBotHomeSafetyStop(BOT, 'side-chat', 'providerSafetyStopped')).toBe(false)
    expect(isBotHomeSafetyStop(BOT, OWNER_HOME, 'providerUnavailable')).toBe(false)
    expect(isBotHomeSafetyStop(BOT, OWNER_HOME, 'usageLimitReached')).toBe(false)
    expect(isBotHomeSafetyStop(BOT, OWNER_HOME, undefined)).toBe(false)
    expect(isBotHomeSafetyStop(null, OWNER_HOME, 'providerSafetyStopped')).toBe(false)
    expect(isBotHomeSafetyStop(BOT, null, 'providerSafetyStopped')).toBe(false)
  })
})
