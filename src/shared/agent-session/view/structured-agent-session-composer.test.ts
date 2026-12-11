import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../skills/discovery/skills'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { nativeChatPickerCommands } from '../../native-chat/input/commands/native-chat-skill-visibility'
import { buildNativeChatPickerItems } from '../../native-chat/input/composer/native-chat-picker-items'
import { queuedMessageEditAcceptsText } from '../../native-chat/input/queued-messages/queued-message-edit-command'
import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import { agentSessionInteractionCommand } from '../options/permissions/agent-session-interaction-mode'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isBareStructuredAgentSessionCompactCommand,
  isStructuredAgentSessionComposerCommand,
  structuredAgentSessionCommandChangesConversation,
  type StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'
import { structuredSessionSlashCommands } from './structured-agent-session-slash-menu'

function makeController(overrides: Partial<StructuredAgentSessionComposerOptions> = {}): {
  controller: StructuredAgentSessionComposerOptions
  ran: { command: AgentSessionConversationCommand; instructions?: string }[]
} {
  const ran: { command: AgentSessionConversationCommand; instructions?: string }[] = []
  return {
    ran,
    controller: {
      agent: 'antigravity',
      snapshot: [],
      conversationCommands: ['clear'],
      invokeAction: async () => false,
      setOption: async () => false,
      runConversationCommand: async (command, instructions) => {
        ran.push({ command, instructions })
        return { accepted: true, error: null }
      },
      ...overrides
    }
  }
}

it('treats only a bare /compact, in any case, as the compaction command', () => {
  for (const text of ['/compact', '/COMPACT', '/Compact  \n']) {
    expect(isBareStructuredAgentSessionCompactCommand(text)).toBe(true)
  }
  for (const text of [' /compact', '/compact now', '/compacted', 'compact']) {
    expect(isBareStructuredAgentSessionCompactCommand(text)).toBe(false)
  }
})

describe('/new alias for clear', () => {
  it('resolves /new to host clear on antigravity and codex without claiming other agents', async () => {
    for (const agent of ['antigravity', 'codex'] as const) {
      expect(isStructuredAgentSessionComposerCommand('/new', agent, [])).toBe(true)
      expect(structuredAgentSessionCommandChangesConversation('/new', agent)).toBe(true)
      expect(queuedMessageEditAcceptsText('/new', agent, undefined, false, false)).toBe(false)

      const { controller, ran } = makeController({ agent })
      expect(await dispatchStructuredAgentSessionComposerCommand('/NEW', controller)).toEqual({
        handled: true,
        accepted: true,
        error: null
      })
      expect(ran).toEqual([{ command: 'clear', instructions: undefined }])
    }

    for (const agent of [
      'claude',
      'openclaude',
      'opencode',
      'opencode2',
      'cursor',
      'grok'
    ] as const) {
      expect(isStructuredAgentSessionComposerCommand('/new', agent, [])).toBe(false)
      const { controller, ran } = makeController({ agent })
      expect(await dispatchStructuredAgentSessionComposerCommand('/new', controller)).toEqual({
        handled: false,
        accepted: false,
        error: null
      })
      expect(ran).toEqual([])
    }
  })

  it('refuses arguments and unsupported hosts using the typed /new name', async () => {
    const withArgs = makeController({ agent: 'antigravity' })
    expect(
      await dispatchStructuredAgentSessionComposerCommand('/new extra', withArgs.controller)
    ).toMatchObject({
      handled: true,
      accepted: false,
      errorCode: 'commandTakesNoArguments',
      errorParams: { name: 'new' }
    })
    expect(withArgs.ran).toEqual([])

    const noClear = makeController({ agent: 'antigravity', conversationCommands: [] })
    expect(
      await dispatchStructuredAgentSessionComposerCommand('/new', noClear.controller)
    ).toMatchObject({
      handled: true,
      accepted: false,
      errorCode: 'commandUnsupportedByHost',
      errorParams: { name: 'new' }
    })
    expect(noClear.ran).toEqual([])
  })

  it('surfaces host-owned /new in the slash menu only when clear is available and preserves namesake skills', () => {
    for (const agent of ['antigravity', 'codex'] as const) {
      const commands = structuredSessionSlashCommands(
        agent,
        ['clear'],
        [{ name: 'new', kind: 'command', description: 'Agent new' }]
      )
      expect(commands.filter((entry) => entry.name === 'new')).toEqual([
        { name: 'new', description: 'Start a new chat', orcaOwned: true }
      ])
    }

    expect(
      structuredSessionSlashCommands('antigravity', [], undefined).some(
        (entry) => entry.name === 'new'
      )
    ).toBe(false)
    expect(
      structuredSessionSlashCommands('antigravity', undefined, undefined).some(
        (entry) => entry.name === 'new'
      )
    ).toBe(false)
    expect(
      structuredSessionSlashCommands('claude', ['clear', 'compact'], undefined).some(
        (entry) => entry.name === 'new'
      )
    ).toBe(false)

    const newSkill: DiscoveredSkill = {
      id: 'skill:new',
      name: 'new',
      description: 'Start a new chat',
      directoryPath: '/tmp/skills/new',
      skillFilePath: '/tmp/skills/new/SKILL.md',
      rootPath: '/tmp/skills',
      sourceKind: 'home',
      sourceLabel: '~/.agents/skills',
      providers: ['agent-skills'],
      installed: true,
      updatedAt: null
    }
    const commands = nativeChatPickerCommands(
      'antigravity',
      structuredSessionSlashCommands('antigravity', ['clear'], undefined),
      [newSkill]
    )
    const items = buildNativeChatPickerItems(commands, [newSkill], 'new', '/', undefined)
    expect(items.map((item) => ({ kind: item.kind, token: item.token }))).toEqual([
      { kind: 'command', token: '/new' },
      { kind: 'skill', token: '/new' }
    ])
  })
})

describe('interaction mode commands', () => {
  const INTERACTION_PILL: SessionOptionDescriptor = {
    id: 'interactionMode',
    label: 'Mode',
    category: 'mode',
    kind: { type: 'select', choices: [] },
    valueSource: 'dispatched',
    transport: 'agent-session',
    settable: true
  }

  it('classifies /default for codex and OpenCode sessions only', () => {
    for (const agent of ['codex', 'opencode', 'opencode2'] as const) {
      expect(agentSessionInteractionCommand(agent, '/default')).toBe('default')
      expect(agentSessionInteractionCommand(agent, '/default  ')).toBe('default')
    }
    expect(agentSessionInteractionCommand('claude', '/default')).toBeNull()
    expect(agentSessionInteractionCommand('claude', '/plan')).toBe('plan')
  })

  it('lists Plan and Build mode rows where the pill exists and typing /default is classified', () => {
    for (const agent of ['codex', 'opencode', 'opencode2'] as const) {
      const commands = structuredSessionSlashCommands(agent, ['clear'], undefined, undefined, true)
      expect(commands.filter((entry) => entry.name === 'plan' || entry.name === 'default')).toEqual(
        [
          { name: 'plan', description: 'Switch to Plan mode', orcaOwned: true },
          { name: 'default', description: 'Switch to Build mode', orcaOwned: true }
        ]
      )
      expect(
        structuredSessionSlashCommands(agent, ['clear'], undefined).some(
          (entry) => entry.name === 'plan' || entry.name === 'default'
        )
      ).toBe(false)
    }
    // Without the classifier gate the row would not answer a typed /default.
    expect(
      structuredSessionSlashCommands('claude', ['clear'], undefined, undefined, true).some(
        (entry) => entry.name === 'default'
      )
    ).toBe(false)
  })

  it('dispatches a typed /default to the mode option on codex and OpenCode sessions', async () => {
    for (const agent of ['codex', 'opencode', 'opencode2'] as const) {
      const picked: string[] = []
      const { controller, ran } = makeController({
        agent,
        snapshot: [INTERACTION_PILL],
        setOption: async (id, value) => {
          picked.push(`${id}=${String(value)}`)
          return true
        }
      })
      expect(await dispatchStructuredAgentSessionComposerCommand('/default', controller)).toEqual({
        handled: true,
        accepted: true,
        error: null
      })
      expect(picked).toEqual(['interactionMode=default'])
      expect(ran).toEqual([])
    }

    const claude = makeController({ agent: 'claude', snapshot: [INTERACTION_PILL] })
    expect(
      await dispatchStructuredAgentSessionComposerCommand('/default', claude.controller)
    ).toEqual({ handled: false, accepted: false, error: null })
  })
})
