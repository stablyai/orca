import { describe, expect, it } from 'vitest'
import {
  agentMenuRowSupportsChat,
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuRow
} from '../agent-launch/picker/agent-launch-picker-rows'
import { listAgentMenuRows } from '../agent-launch/picker/agent-launch-picker-listing'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  botAgentChoices,
  botAgentsNotRunnable,
  botChatRows,
  hostNewChatAgents,
  hostNewChatRows,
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

describe('hostNewChatAgents', () => {
  it('lists the agents a bot chat can run here or says why not, never install-first chats', () => {
    const model = settled(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'cli', agent: 'gemini', chat: true },
        { kind: 'chat-unavailable', agent: 'cursor', reason: 'not-on-host' },
        // Offers to install the agent first: not one the user has.
        { kind: 'chat', agent: 'grok', setup: true },
        // A CLI with no chat: a bot can't run it.
        { kind: 'cli', agent: 'pi' }
      ],
      ['claude', 'gemini', 'cursor', 'pi']
    )
    expect(hostNewChatAgents(model)).toEqual([
      { agent: 'claude' },
      { agent: 'cursor', unavailable: 'not-on-host' },
      { agent: 'gemini' }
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
    const agents = hostNewChatAgents(settled(rows, ['claude', 'codex'])).map((entry) => entry.agent)
    expect(agents).toContain('claude')
    expect(agents).not.toContain('codex')
  })
})

it('keeps a CLI row beside a chat or a CLI too old for chat, never beside no chat here', () => {
  const rows: NewTabAgentMenuRow[] = [
    { kind: 'chat-unavailable', agent: 'cursor', reason: 'too-old' },
    { kind: 'chat-unavailable', agent: 'gemini', reason: 'not-on-host' },
    { kind: 'cli', agent: 'cursor' },
    { kind: 'cli', agent: 'gemini' },
    { kind: 'chat', agent: 'grok', setup: true }
  ]
  expect(botChatRows(rows)).toEqual([rows[0], rows[1], rows[2]])
})

it('lists a host’s too-old agent as its own rows would, never startable', () => {
  const rows = hostNewChatRows([{ agent: 'claude' }, { agent: 'copilot', unavailable: 'too-old' }])
  expect(listAgentMenuRows(rows).map((row) => row.agent)).toContain('copilot')
  expect(rows.some((row) => row.agent === 'copilot' && agentMenuRowSupportsChat(row))).toBe(false)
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
