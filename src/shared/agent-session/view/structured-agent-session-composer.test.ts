import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../skills/discovery/skills'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { nativeChatPickerCommands } from '../../native-chat/input/commands/native-chat-skill-visibility'
import { buildNativeChatPickerItems } from '../../native-chat/input/composer/native-chat-picker-items'
import { queuedMessageEditAcceptsText } from '../../native-chat/input/queued-messages/queued-message-edit-command'
import {
  agentSessionInteractionCommand,
  parseAgentSessionInteractionCommand
} from '../options/permissions/agent-session-interaction-mode'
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

describe('interaction mode prefix parsing', () => {
  const interactionSnapshot = [
    {
      id: 'interactionMode',
      label: 'Mode',
      category: 'mode' as const,
      kind: {
        type: 'select' as const,
        currentValue: 'default',
        choices: [
          { value: 'default', label: 'Build' },
          { value: 'plan', label: 'Plan' }
        ]
      },
      valueSource: 'default' as const,
      transport: 'agent-session' as const,
      settable: true
    }
  ]

  it('parses line-leading /plan and Codex /default with optional multiline prompts', () => {
    expect(parseAgentSessionInteractionCommand('claude', '/plan')).toEqual({
      mode: 'plan',
      token: '/plan',
      prompt: ''
    })
    expect(parseAgentSessionInteractionCommand('claude', '/PLAN   ')).toEqual({
      mode: 'plan',
      token: '/plan',
      prompt: ''
    })
    expect(
      parseAgentSessionInteractionCommand('claude', '/plan describe the architecture')
    ).toEqual({
      mode: 'plan',
      token: '/plan',
      prompt: 'describe the architecture'
    })
    expect(parseAgentSessionInteractionCommand('claude', '/plan\n  line 1\n  line 2  ')).toEqual({
      mode: 'plan',
      token: '/plan',
      prompt: '  line 1\n  line 2'
    })
    expect(parseAgentSessionInteractionCommand('codex', '/DEFAULT ship it')).toEqual({
      mode: 'default',
      token: '/default',
      prompt: 'ship it'
    })
    expect(parseAgentSessionInteractionCommand('claude', '/default ship it')).toBeNull()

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
