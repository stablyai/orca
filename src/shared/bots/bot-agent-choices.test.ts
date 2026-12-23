import { describe, expect, it } from 'vitest'
import {
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  botAgentChoices,
  botHomeOffers,
  botAgentsNotRunnable,
  botNewChatAgents,
  hostBotSideChatAgents,
  hostNewChatAgents,
  newBotAgent,
  readyBotDefaultAgent,
  type BotAgentMenuModel
} from './bot-agent-choices'

const settled = (
  rows: NewTabAgentMenuRow[],
  detectedIds: string[] | null = rows.map((row) => row.agent)
): Extract<BotAgentMenuModel, { state: 'settled' }> => ({
  state: 'settled',
  rows,
  detection: { detectedIds }
})

describe('botNewChatAgents', () => {
  it('lists nothing while the menu is still learning the host', () => {
    expect(botNewChatAgents({ agent: 'claude' }, { state: 'loading' })).toEqual([])
  })

  it('lists the agents that start here as the + menu does, the bot’s own first', () => {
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
    // Cursor's chat can't start here, so like the + menu it waits for a search.
    expect(botNewChatAgents({ agent: 'gemini' }, model)).toEqual([
      { agent: 'gemini' },
      { agent: 'claude' }
    ])
    expect(botNewChatAgents({ agent: 'gemini' }, model, true)).toEqual([
      { agent: 'gemini' },
      { agent: 'claude' },
      { agent: 'cursor', unavailable: 'not-on-host' }
    ])
  })

  it('lists every agent when none starts a side chat, and never offers one that can’t', () => {
    const noneStarts = settled([
      { kind: 'chat-unavailable', agent: 'copilot', reason: 'too-old' },
      { kind: 'cli', agent: 'copilot' },
      { kind: 'chat-unavailable', agent: 'claude', reason: 'windows' },
      { kind: 'cli', agent: 'claude' }
    ])
    expect(botNewChatAgents({ agent: 'claude' }, noneStarts)).toEqual([
      { agent: 'claude', unavailable: 'windows' },
      { agent: 'copilot', unavailable: 'too-old' }
    ])
    // The bot's own agent alone, still never startable: a CLI with no chat, or one to install first.
    expect(botNewChatAgents({ agent: 'pi' }, settled([{ kind: 'cli', agent: 'pi' }]))).toEqual([
      { agent: 'pi', unavailable: 'not-on-host' }
    ])
    const installFirst = settled([{ kind: 'chat', agent: 'claude', setup: true }], [])
    expect(botNewChatAgents({ agent: 'claude' }, installFirst, true)).toEqual([
      { agent: 'claude', unavailable: 'not-installed' }
    ])
  })

  it('keeps a CLI too old for chat listed, disabled, and never an agent with no chat', () => {
    const model = settled([
      { kind: 'chat', agent: 'claude' },
      { kind: 'chat-unavailable', agent: 'copilot', reason: 'too-old' },
      { kind: 'cli', agent: 'copilot' },
      { kind: 'chat-unavailable', agent: 'cursor', reason: 'not-on-host' },
      { kind: 'cli', agent: 'cursor' },
      // An installed CLI with no chat at all: a bot can't run it.
      { kind: 'cli', agent: 'pi' }
    ])
    expect(botNewChatAgents({ agent: 'claude' }, model)).toEqual([
      { agent: 'claude' },
      { agent: 'copilot', unavailable: 'too-old' }
    ])
    expect(hostNewChatAgents(model)).toEqual([
      { agent: 'claude' },
      { agent: 'cursor', unavailable: 'not-on-host' },
      { agent: 'copilot', unavailable: 'too-old' }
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
    searchAgents: [{ agent: 'claude' }],
    workspaceTabs: 'all'
  })
})

it('offers a shared agent its owner’s agents, its own first, and a teammate’s tabs', () => {
  // This computer's own agents don't matter: the chat runs on the owner's.
  const here = settled([{ kind: 'chat', agent: 'claude' }])
  const ownerAgents = [{ agent: 'claude' as const }, { agent: 'codex' as const }]
  expect(botHomeOffers({ agent: 'codex' }, here, { ownerAgents })).toEqual({
    agents: [{ agent: 'codex' }, { agent: 'claude' }],
    searchAgents: [{ agent: 'codex' }, { agent: 'claude' }],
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
  it('only picks Unharnessed when explicitly selected as the default', () => {
    expect(newBotAgent(['unharnessed'], undefined)).toBeUndefined()
    expect(newBotAgent(['unharnessed'], 'unharnessed')).toBe('unharnessed')
  })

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

  it('offers an installed chat-only agent under terminal default only when opted in', () => {
    const args: Parameters<typeof buildNewTabAgentMenuRows>[0] = {
      settings: { agentDefaultSurface: 'terminal' },
      detectedOnHost: [],
      chatAgents: ['claude', 'dsh'],
      hostChatAnswer: () => 'yes',
      chatProgram: (agent) => (agent === 'dsh' ? 'available' : 'missing'),
      offerAgentSetup: true,
      hostPlatform: 'linux'
    }
    expect(buildNewTabAgentMenuRows(args)).toContainEqual({
      kind: 'chat',
      agent: 'claude',
      setup: true
    })
    expect(buildNewTabAgentMenuRows(args).map((row) => row.agent)).not.toContain('dsh')
    // The chat-only install is the host's agent: no install-first fallback joins it.
    const rows = buildNewTabAgentMenuRows({ ...args, includeChatOnlyInstalled: true })
    expect(rows).toEqual([{ kind: 'chat', agent: 'dsh' }])
    expect(readyBotDefaultAgent(settled(rows, []), undefined)).toBe('dsh')
    // A refused chat-only install still leaves the host the chats that set up a first agent.
    const refused = buildNewTabAgentMenuRows({
      ...args,
      chatAgents: ['claude', 'codex', 'dsh'],
      includeChatOnlyInstalled: true,
      hostChatAnswer: (agent) => (agent === 'dsh' ? 'too-old' : 'yes')
    })
    expect(refused).toEqual([
      { kind: 'chat', agent: 'claude', setup: true },
      { kind: 'chat', agent: 'codex', setup: true }
    ])
  })

  it('says an installed CLI is too old for a bot under either default, and never offers it', () => {
    for (const agentDefaultSurface of ['terminal', 'chat'] as const) {
      const rows = buildNewTabAgentMenuRows({
        settings: { agentDefaultSurface },
        detectedOnHost: ['claude', 'devin'],
        chatAgents: ['claude', 'devin'],
        hostChatAnswer: (agent) => (agent === 'devin' ? 'too-old' : 'yes'),
        chatProgram: () => 'available',
        includeChatOnlyInstalled: true
      })
      const model = settled(rows, ['claude', 'devin'])
      expect(rows).toContainEqual({ kind: 'chat-unavailable', agent: 'devin', reason: 'too-old' })
      expect(botAgentChoices(model)).toEqual(['claude'])
      expect(botAgentsNotRunnable(model).devin).toBe('too-old')
      expect(hostNewChatAgents(model)).toContainEqual({ agent: 'devin', unavailable: 'too-old' })
      expect(botNewChatAgents({ agent: 'claude' }, model)).toContainEqual({
        agent: 'devin',
        unavailable: 'too-old'
      })
    }
  })

  it('still says why the bot’s own agent can’t run when only a too-old one is installed', () => {
    for (const agentDefaultSurface of ['terminal', 'chat'] as const) {
      const rows = buildNewTabAgentMenuRows({
        settings: { agentDefaultSurface },
        detectedOnHost: ['devin'],
        chatAgents: ['claude', 'devin'],
        hostChatAnswer: (agent) => (agent === 'devin' ? 'too-old' : 'yes'),
        chatProgram: (agent) => (agent === 'devin' ? 'available' : 'missing'),
        includeChatOnlyInstalled: true
      })
      const model = settled(rows, ['devin'])
      expect(botNewChatAgents({ agent: 'claude' }, model)).toEqual([
        { agent: 'claude', unavailable: 'not-installed' },
        { agent: 'devin', unavailable: 'too-old' }
      ])
      expect(hostBotSideChatAgents({ agent: 'claude' }, hostNewChatAgents(model))).toEqual([
        { agent: 'claude' },
        { agent: 'devin', unavailable: 'too-old' }
      ])
    }
  })

  it('keeps one CLI row for a too-old agent in the workspace + menu under a terminal default', () => {
    const rows = buildNewTabAgentMenuRows({
      settings: { agentDefaultSurface: 'terminal' },
      detectedOnHost: ['devin'],
      chatAgents: ['devin'],
      hostChatAnswer: () => 'too-old',
      chatProgram: () => 'available'
    })
    expect(rows).toEqual([{ kind: 'cli', agent: 'devin' }])
  })
})
