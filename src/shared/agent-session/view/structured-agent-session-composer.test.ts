import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../skills/discovery/skills'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { nativeChatPickerCommands } from '../../native-chat/input/commands/native-chat-skill-visibility'
import { buildNativeChatPickerItems } from '../../native-chat/input/composer/native-chat-picker-items'
import { queuedMessageEditAcceptsText } from '../../native-chat/input/queued-messages/queued-message-edit-command'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isBareStructuredAgentSessionCompactCommand,
  isStructuredAgentSessionComposerCommand,
  structuredAgentSessionCommandChangesConversation,
  type StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'
import { structuredSessionSlashCommands } from './structured-agent-session-slash-menu'
import { withNativeChatOrcaCommands } from '../../native-chat/input/commands/native-chat-orca-commands'
import { withNativeChatSideChatCommands } from '../../native-chat/input/commands/native-chat-side-chat-command'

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

  it('orders high-frequency session commands first and sinks antigravity skill-named commands to skills', () => {
    const reported = [
      { name: 'review', kind: 'command' as const, description: 'Review changes' },
      {
        name: 'norman-figure',
        kind: 'command' as const,
        description: 'Reported skill text that differs from SKILL.md'
      },
      { name: 'help', kind: 'command' as const, description: 'Show help' }
    ]
    const base = structuredSessionSlashCommands(
      'antigravity',
      ['clear', 'compact'],
      reported,
      true,
      true,
      true
    )
    const withOrca = withNativeChatOrcaCommands(base, {
      resume: 'Open History',
      fork: 'Fork chat'
    })
    const fullMenu = withNativeChatSideChatCommands(withOrca, {
      btw: 'Fork side chat',
      side: 'Fork side chat',
      argumentHint: '<question>',
      unavailableReason: null
    })

    const skill: DiscoveredSkill = {
      id: 'skill:norman-figure',
      name: 'norman-figure',
      description: 'Different SKILL.md frontmatter description',
      directoryPath: '/tmp/skills/norman-figure',
      skillFilePath: '/tmp/skills/norman-figure/SKILL.md',
      rootPath: '/tmp/skills',
      sourceKind: 'home',
      sourceLabel: '~/.agents/skills',
      providers: ['agent-skills'],
      installed: true,
      updatedAt: null
    }
    const classified = nativeChatPickerCommands('antigravity', fullMenu, [skill])
    const items = buildNativeChatPickerItems(classified, [skill], '', '/', undefined)
    const commandTokens = items.filter((item) => item.kind === 'command').map((item) => item.token)
    const skillTokens = items.filter((item) => item.kind === 'skill').map((item) => item.token)

    expect(commandTokens.slice(0, 3)).toEqual(['/compact', '/clear', '/new'])
    expect(commandTokens).toContain('/review')
    expect(commandTokens).toContain('/help')
    expect(commandTokens).not.toContain('/norman-figure')
    expect(commandTokens.indexOf('/review')).toBeLessThan(commandTokens.indexOf('/plan'))
    expect(commandTokens.indexOf('/review')).toBeLessThan(commandTokens.indexOf('/model'))
    expect(commandTokens.indexOf('/review')).toBeLessThan(commandTokens.indexOf('/side'))
    expect(skillTokens).toEqual(['/norman-figure'])
  })
})
