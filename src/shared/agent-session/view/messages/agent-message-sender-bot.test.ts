import { describe, expect, it } from 'vitest'
import { createOrcaSessionId } from '../../identity/orca-session-address'
import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import { folderWorkspaceKey } from '../../../workspace/identity/workspace-scope'
import {
  agentMessageSenderKey,
  senderBotMark,
  createSameHostBotIndexCache,
  resolveSameHostSenderBot,
  type SameHostBotRecord
} from './agent-message-sender-bot'

const SESSION_HOME = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_SIDE = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

const sender = (
  name: string | null,
  extra?: Partial<AgentMessageSender>,
  sessionId = SESSION_SIDE
): AgentMessageSender => ({
  party: {
    address: `orca_session_id:${sessionId}`,
    terminalHandle: null,
    orcaSessionId: sessionId
  },
  name,
  agent: 'claude',
  ...extra
})

describe('agent-message-sender-bot', () => {
  const ux: SameHostBotRecord = {
    name: 'Design Helper',
    folderWorkspaceId: 'ws-ux',
    chatSessionId: SESSION_HOME
  }
  const dupA: SameHostBotRecord = { name: 'Helper', folderWorkspaceId: 'ws-a' }
  const dupB: SameHostBotRecord = { name: 'helper ', folderWorkspaceId: 'ws-b' }

  it('caches O(1) indexes per snapshot and resolves located home, Home Chat, and unique name', () => {
    const getIndex = createSameHostBotIndexCache<SameHostBotRecord>()
    const bots = [ux, dupA, dupB]
    const index = getIndex(bots)
    expect(getIndex(bots)).toBe(index)

    expect(resolveSameHostSenderBot(sender('Unknown'), index, folderWorkspaceKey('ws-ux'))).toBe(ux)
    expect(resolveSameHostSenderBot(sender('Renamed', { bot: true }, SESSION_HOME), index)).toBe(ux)
    expect(resolveSameHostSenderBot(sender('  design helper ', { bot: true }), index)).toBe(ux)
    expect(resolveSameHostSenderBot(sender('Helper', { bot: true }), index)).toBeNull()
    expect(resolveSameHostSenderBot(sender('Design Helper'), index, 'repo::/tmp/wt')).toBeNull()
  })

  it.each<Partial<AgentMessageSender>>([
    { host: 'Build Mac' },
    { botHostId: 'install-2' },
    { botId: 'remote' },
    { teammate: true },
    { party: { ...sender(null).party, orcaSessionId: null } }
  ])('rejects unproven local identity %o even in a matching home', (extra) => {
    const index = createSameHostBotIndexCache<SameHostBotRecord>()([ux])
    expect(
      resolveSameHostSenderBot(
        sender(ux.name, { bot: true, ...extra }),
        index,
        folderWorkspaceKey('ws-ux')
      )
    ).toBeNull()
  })

  it('prefers catalog marks, then carried marks, leaving ordinary senders alone', () => {
    const bot = sender('Helper', { bot: true, botAvatar: 'mascot:A1' })
    const carried = ({ avatar }: { avatar: string | null }) => avatar ?? ''
    expect(senderBotMark(bot, 'catalog', carried)).toBe('catalog')
    expect(senderBotMark(bot, null, carried)).toBe('mascot:A1')
    expect(senderBotMark(sender('Worker'), null, carried)).toBeNull()
    // The carried identity carries the sender address: two same-name senders differ by it.
    expect(senderBotMark(bot, null, (identity) => identity)).toEqual({
      name: 'Helper',
      avatar: 'mascot:A1',
      address: bot.party.address
    })
  })

  it('keys a sender by session, then host bot, then address, then name', () => {
    expect(agentMessageSenderKey(undefined)).toBe('')
    expect(agentMessageSenderKey(sender('Helper'))).toBe(SESSION_SIDE)
    expect(
      agentMessageSenderKey(
        sender('Helper', {
          botId: 'b1',
          botHostId: 'h1',
          party: { address: 'term_x', terminalHandle: null, orcaSessionId: null }
        })
      )
    ).toBe('h1:b1')
    expect(
      agentMessageSenderKey(
        sender('Helper', {
          party: { address: 'term_x', terminalHandle: null, orcaSessionId: null }
        })
      )
    ).toBe('term_x')
    expect(
      agentMessageSenderKey(
        sender('Helper', {
          party: { address: '', terminalHandle: null, orcaSessionId: null }
        })
      )
    ).toBe('Helper')
  })
})
