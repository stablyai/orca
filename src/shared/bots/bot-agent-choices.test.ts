import { describe, expect, it } from 'vitest'
import {
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  botAgentChoices,
  botHomeOffers,
  hostBotSideChatAgents,
  botAgentsNotRunnable,
  botNewChatAgents,
  newBotAgent,
  readyBotDefaultAgent,
  type BotAgentMenuModel
} from './bot-agent-choices'

const settled = (
  rows: NewTabAgentMenuRow[],
  detectedIds: string[] | null = rows.map((row) => row.agent)
): BotAgentMenuModel => ({ state: 'settled', rows, detection: { detectedIds } })

describe('botNewChatAgents', () => {
  it('filters installed OpenClaw locally and remotely unless this bot has an active binding', () => {
    const model = settled([{ kind: 'chat', agent: 'openclaw' }])
    const bot = { agent: 'claude' } as const
    const dormant = { ...bot, gatewayAgent: 'saved' }
    const bound = { agent: 'openclaw', gatewayAgent: 'saved' } as const
    expect(botNewChatAgents(dormant, model)).toEqual([
      { agent: 'claude', unavailable: 'not-installed' }
    ])
    expect(hostBotSideChatAgents(dormant, [{ agent: 'openclaw' }])).toEqual([{ agent: 'claude' }])
    expect(botNewChatAgents(bot, model)).toEqual([
      { agent: 'claude', unavailable: 'not-installed' }
    ])
    expect(botNewChatAgents(bound, model)).toEqual([{ agent: 'openclaw' }])
    expect(hostBotSideChatAgents(bot, [{ agent: 'openclaw' }])).toEqual([{ agent: 'claude' }])
    expect(hostBotSideChatAgents(bound, [{ agent: 'openclaw' }])).toEqual([{ agent: 'openclaw' }])
    expect(hostBotSideChatAgents({ agent: 'openclaw' }, null)).toEqual([])
    expect(botNewChatAgents({ agent: 'openclaw' }, model)).toEqual([])
  })

  it('lists nothing while the menu is still learning the host', () => {
    expect(botNewChatAgents({ agent: 'claude' }, { state: 'loading' })).toEqual([])
  })

  it('lists only the agents enabled here, the bot’s own first', () => {
    const model = settled(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'cli', agent: 'gemini', chat: true },
        { kind: 'chat-unavailable', agent: 'cursor', reason: 'not-on-host' },
        // Offers to install the agent first: not one the user has.
        { kind: 'chat', agent: 'grok', setup: true },
        { kind: 'chat', agent: 'kimi', setup: true }
      ],
      ['claude', 'gemini', 'cursor']
    )
    expect(botNewChatAgents({ agent: 'gemini' }, model)).toEqual([
      { agent: 'gemini' },
      { agent: 'claude' },
      { agent: 'cursor', unavailable: 'not-on-host' }
    ])
  })

  it('leaves out agents disabled in Agent settings', () => {
    const rows = buildNewTabAgentMenuRows({
      settings: { disabledTuiAgents: ['codex'] },
      detectedOnHost: ['claude', 'codex'],
      chatAgents: ['claude', 'codex'],
      hostChatAnswer: () => 'yes',
      chatProgram: () => 'available'
    })
    const agents = botNewChatAgents({ agent: 'claude' }, settled(rows, ['claude', 'codex'])).map(
      (entry) => entry.agent
    )
    expect(agents).toContain('claude')
    expect(agents).not.toContain('codex')
  })

  it('falls back to the bot’s own agent when none is enabled', () => {
    const setupOnly = settled([{ kind: 'chat', agent: 'grok', setup: true }], [])
    expect(botNewChatAgents({ agent: 'claude' }, setupOnly)).toEqual([
      { agent: 'claude', unavailable: 'not-installed' }
    ])
    expect(botNewChatAgents({ agent: 'claude' }, settled([], null))).toEqual([
      { agent: 'claude', unavailable: 'check-failed' }
    ])
  })
})

it('offers its owner every workspace tab, and this computer’s agents', () => {
  const here = settled([{ kind: 'chat', agent: 'claude' }])
  expect(botHomeOffers({ agent: 'claude' }, here, null)).toEqual({
    agents: [{ agent: 'claude' }],
    workspaceTabs: 'all'
  })
})

it('offers a shared agent its owner’s agents, its own first, and a teammate’s tabs', () => {
  // This computer's own agents don't matter: the chat runs on the owner's.
  const here = settled([{ kind: 'chat', agent: 'claude' }])
  const ownerAgents = [{ agent: 'claude' as const }, { agent: 'codex' as const }]
  expect(botHomeOffers({ agent: 'codex' }, here, { ownerAgents })).toEqual({
    agents: [{ agent: 'codex' }, { agent: 'claude' }],
    workspaceTabs: 'teammate'
  })
  // Until the owner's computer answers, the agent's own.
  expect(botHomeOffers({ agent: 'codex' }, here, { ownerAgents: null }).agents).toEqual([
    { agent: 'codex' }
  ])
})

describe('botAgentChoices', () => {
  it('never offers an agent the host lacks as the first choice when installed agents are required', () => {
    // A WSL distro without Linux agents: only chats that would install one first.
    const setupOnly = settled(
      [
        { kind: 'chat', agent: 'grok', setup: true },
        { kind: 'chat', agent: 'claude', setup: true }
      ],
      []
    )
    expect(botAgentChoices(setupOnly, undefined, true)).toEqual([])
    const mixed = settled([
      { kind: 'chat', agent: 'claude', setup: true },
      { kind: 'cli', agent: 'codex', chat: true }
    ])
    expect(botAgentChoices(mixed, undefined, true)).toEqual(['codex'])
  })
})

describe('readyBotDefaultAgent', () => {
  it('keeps a ready default, not one whose chat installs it first', () => {
    const model = settled([
      { kind: 'chat', agent: 'claude' },
      { kind: 'chat', agent: 'codex', setup: true }
    ])
    const choices = botAgentChoices(model)
    expect(newBotAgent(choices, readyBotDefaultAgent(model, 'codex'))).toBe('claude')
    expect(newBotAgent(choices, readyBotDefaultAgent(model, 'claude'))).toBe('claude')
    const ready = settled([
      { kind: 'chat', agent: 'claude' },
      { kind: 'cli', agent: 'codex', chat: true }
    ])
    expect(newBotAgent(botAgentChoices(ready), readyBotDefaultAgent(ready, 'codex'))).toBe('codex')
    // Antigravity is listed before Grok, but a new bot without a ready default still gets Grok.
    expect(newBotAgent(['antigravity', 'grok'], undefined)).toBe('grok')
  })

  it('picks an installed agent over higher-priority ones New bot only offers to install', () => {
    const menu = (detectedOnHost: TuiAgent[]): BotAgentMenuModel =>
      settled(
        buildNewTabAgentMenuRows({
          settings: { agentDefaultSurface: 'chat' },
          detectedOnHost,
          chatAgents: ['claude', 'codex', 'antigravity'],
          hostChatAnswer: () => 'yes',
          chatProgram: (agent) => (detectedOnHost.includes(agent) ? 'available' : 'missing'),
          offerAgentSetup: true,
          hostPlatform: 'darwin'
        }),
        detectedOnHost
      )
    const agyOnly = menu(['antigravity'])
    const choices = botAgentChoices(agyOnly)
    expect(choices).toEqual(['claude', 'codex', 'antigravity'])
    for (const hostDefault of [undefined, 'claude', 'antigravity']) {
      expect(newBotAgent(choices, readyBotDefaultAgent(agyOnly, hostDefault))).toBe('antigravity')
    }
    // With nothing installed, the install-first offers are all there is.
    const none = menu([])
    expect(newBotAgent(botAgentChoices(none), readyBotDefaultAgent(none, undefined))).toBe('claude')
  })
})

describe('botAgentsNotRunnable', () => {
  it('counts an agent New bot would only install first as not installed, for a card that asks for it', () => {
    const rows = buildNewTabAgentMenuRows({
      settings: { disabledTuiAgents: ['codex'] },
      detectedOnHost: ['claude', 'codex'],
      chatAgents: ['claude', 'codex'],
      hostChatAnswer: () => 'yes',
      chatProgram: () => 'available'
    })
    const model = settled(
      [...rows, { kind: 'chat', agent: 'grok', setup: true }],
      ['claude', 'codex']
    )
    // New bot still offers Grok (to install), but a card asking for it can't create it as it is.
    expect(botAgentChoices(model)).toContain('grok')
    const missing = botAgentsNotRunnable(model)
    expect(missing.claude).toBeUndefined()
    expect(missing.grok).toBe('not-installed')
    expect(missing.codex).toBe('off')
  })
})
