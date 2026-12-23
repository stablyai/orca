import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../skills/discovery/skills'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { nativeChatPickerCommands } from '../../native-chat/input/commands/native-chat-skill-visibility'
import { buildNativeChatPickerItems } from '../../native-chat/input/composer/native-chat-picker-items'
import { queuedMessageEditAcceptsText } from '../../native-chat/input/queued-messages/queued-message-edit-command'
import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import { createStructuredAgentSessionOptionState } from '../options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../options/view/structured-agent-session-option-snapshot'
import {
  agentSessionInteractionCommand,
  parseAgentSessionInteractionCommand
} from '../options/permissions/agent-session-interaction-mode'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isBareStructuredAgentSessionClearCommand,
  isBareStructuredAgentSessionCompactCommand,
  isStructuredAgentSessionComposerCommand,
  isStructuredAgentSessionHostCommand,
  structuredAgentSessionCommandChangesConversation,
  type StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'
import { shouldDispatchStructuredPickerCommand } from './structured-picker-command-dispatch'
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

it('treats only a bare /clear (and /new on clear-alias agents) as the clear command', () => {
  for (const text of ['/clear', '/CLEAR', '/Clear  \n']) {
    expect(isBareStructuredAgentSessionClearCommand(text)).toBe(true)
  }
  for (const text of [' /clear', '/clear now', '/cleared', 'clear']) {
    expect(isBareStructuredAgentSessionClearCommand(text)).toBe(false)
  }
  expect(isBareStructuredAgentSessionClearCommand('/new', 'codex')).toBe(true)
  expect(isBareStructuredAgentSessionClearCommand('/NEW  ', 'antigravity')).toBe(true)
  expect(isBareStructuredAgentSessionClearCommand('/new', 'claude')).toBe(false)
  expect(isBareStructuredAgentSessionClearCommand('/new now', 'codex')).toBe(false)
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
      const commands = structuredSessionSlashCommands(agent, ['clear'], undefined, {
        interactionModeSupported: true
      })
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
      structuredSessionSlashCommands('claude', ['clear'], undefined, {
        interactionModeSupported: true
      }).some((entry) => entry.name === 'default')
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

describe('agent-advertised /compact pass-through', () => {
  // What an agent reports for its `/` menu; Orca adds the same rows for Claude and Codex.
  const advertisedCommands = [
    { name: 'clear', kind: 'command' as const, description: 'Clear context' },
    { name: 'compact', kind: 'command' as const, description: 'Compact conversation context' }
  ]

  it('sends an advertised /compact, with or without instructions, as prompt text', async () => {
    const { controller, ran } = makeController({
      agent: 'kiro',
      conversationCommands: ['clear'],
      sessionCommands: advertisedCommands
    })
    for (const text of ['/compact', '/compact retain API decisions']) {
      expect(isStructuredAgentSessionHostCommand(text, false, 'kiro', [], false, controller)).toBe(
        false
      )
      expect(await dispatchStructuredAgentSessionComposerCommand(text, controller)).toEqual({
        handled: false,
        accepted: false,
        error: null
      })
    }
    expect(ran).toEqual([])
  })

  it('keeps /clear with the host even when the agent advertises it', async () => {
    const { controller, ran } = makeController({
      agent: 'kiro',
      conversationCommands: ['clear'],
      sessionCommands: advertisedCommands
    })
    expect(
      isStructuredAgentSessionHostCommand('/clear', false, 'kiro', [], false, controller)
    ).toBe(true)
    await dispatchStructuredAgentSessionComposerCommand('/clear', controller)
    expect(ran).toEqual([{ command: 'clear', instructions: undefined }])
  })

  it('does not pass through while the host has not reported its conversation commands', async () => {
    const { controller, ran } = makeController({
      agent: 'codex',
      conversationCommands: undefined,
      sessionCommands: advertisedCommands
    })
    expect(
      isStructuredAgentSessionHostCommand('/compact', false, 'codex', [], false, controller)
    ).toBe(true)
    expect(
      await dispatchStructuredAgentSessionComposerCommand('/compact', controller)
    ).toMatchObject({ handled: true, accepted: false, errorCode: 'commandUnsupportedByHost' })
    expect(ran).toEqual([])
  })

  it('runs /compact on the host when the host reports it', async () => {
    const { controller, ran } = makeController({
      agent: 'codex',
      conversationCommands: ['clear', 'compact'],
      sessionCommands: advertisedCommands
    })
    expect(
      isStructuredAgentSessionHostCommand('/compact', false, 'codex', [], false, controller)
    ).toBe(true)
    await dispatchStructuredAgentSessionComposerCommand('/compact', controller)
    expect(ran).toEqual([{ command: 'compact', instructions: undefined }])
  })

  it('still refuses /compact the agent did not advertise', async () => {
    const { controller, ran } = makeController({
      agent: 'kiro',
      conversationCommands: ['clear'],
      sessionCommands: [{ name: 'goal', kind: 'command', description: 'Set a goal' }]
    })
    expect(
      await dispatchStructuredAgentSessionComposerCommand('/compact', controller)
    ).toMatchObject({
      handled: true,
      accepted: false,
      errorCode: 'commandUnsupportedByHost',
      errorParams: { name: 'compact' }
    })
    expect(ran).toEqual([])
  })
})

describe('interaction mode prefix parsing', () => {
  const interactionSnapshot = structuredAgentSessionOptionSnapshot({
    ...createStructuredAgentSessionOptionState('claude', null),
    interactionModeSupported: true
  })

  it('parses line-leading /plan and Codex /default with optional multiline prompts', () => {
    const cases: [string, string, ReturnType<typeof parseAgentSessionInteractionCommand>][] = [
      ['claude', '/plan', { mode: 'plan', token: '/plan', prompt: '' }],
      ['claude', '/PLAN   ', { mode: 'plan', token: '/plan', prompt: '' }],
      ['claude', '/plan describe it', { mode: 'plan', token: '/plan', prompt: 'describe it' }],
      [
        'claude',
        '/plan\n  line 1\n  line 2  ',
        { mode: 'plan', token: '/plan', prompt: '  line 1\n  line 2' }
      ],
      ['codex', '/DEFAULT ship it', { mode: 'default', token: '/default', prompt: 'ship it' }],
      ['opencode', '/default ship it', { mode: 'default', token: '/default', prompt: 'ship it' }],
      ['claude', '/default ship it', null]
    ]
    for (const [agent, draft, expected] of cases) {
      expect(parseAgentSessionInteractionCommand(agent, draft)).toEqual(expected)
    }
    for (const draft of [' /plan foo', '/planning foo', '/plan/foo', 'hello /plan foo']) {
      expect(parseAgentSessionInteractionCommand('codex', draft)).toBeNull()
    }
  })

  it('treats only bare mode commands as no-message host commands while rejecting both in queued edits', () => {
    expect(agentSessionInteractionCommand('claude', '/PLAN')).toBe('plan')
    expect(agentSessionInteractionCommand('claude', '/plan foo')).toBeNull()
    expect(isStructuredAgentSessionComposerCommand('/plan', 'claude', interactionSnapshot)).toBe(
      true
    )
    expect(
      isStructuredAgentSessionComposerCommand('/plan foo', 'claude', interactionSnapshot)
    ).toBe(false)

    expect(queuedMessageEditAcceptsText('/plan', 'claude', undefined, false, true)).toBe(false)
    expect(queuedMessageEditAcceptsText('/plan foo', 'claude', undefined, false, true)).toBe(false)
    expect(queuedMessageEditAcceptsText('/default foo', 'codex', undefined, false, true)).toBe(
      false
    )
    expect(queuedMessageEditAcceptsText('/default foo', 'claude', undefined, false, true)).toBe(
      true
    )
    expect(queuedMessageEditAcceptsText('/plan foo', 'claude', undefined, false, false)).toBe(true)
  })
})

describe('shouldDispatchStructuredPickerCommand (#78695)', () => {
  const interactionSnapshot = structuredAgentSessionOptionSnapshot({
    ...createStructuredAgentSessionOptionState('antigravity', null),
    interactionModeSupported: true
  })

  it('completes agent-reported slash commands instead of dispatching them bare', () => {
    for (const commandName of ['swarm', 'teamwork', 'grill-me', 'boost']) {
      expect(
        shouldDispatchStructuredPickerCommand({
          commandName,
          draftText: `/${commandName}`,
          hostSetsGoals: true,
          agent: 'antigravity',
          snapshot: interactionSnapshot,
          opensMcpPanel: true,
          ownership: {
            conversationCommands: ['clear'],
            sessionCommands: [{ name: commandName, kind: 'command', description: 'Built-in' }]
          }
        })
      ).toBe(false)
    }
  })

  it('dispatches bare host actions and completes agent-owned compact or drafts with trailing text', () => {
    const base = {
      hostSetsGoals: false,
      agent: 'antigravity' as const,
      snapshot: interactionSnapshot,
      opensMcpPanel: false,
      ownership: {
        conversationCommands: ['clear', 'compact'] as const,
        sessionCommands: [{ name: 'compact', kind: 'command' as const, description: 'Compact' }]
      }
    }
    for (const commandName of ['clear', 'new', 'model', 'effort', 'compact', 'plan']) {
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl' })
      ).toBe(true)
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl ' })
      ).toBe(true)
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl fix bug' })
      ).toBe(false)
    }
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'goal',
        draftText: '/goal',
        hostSetsGoals: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'mcp',
        draftText: '/mcp',
        opensMcpPanel: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'compact',
        draftText: '/compact',
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'compact', kind: 'command', description: 'Compact' }]
        }
      })
    ).toBe(false)
  })
})
