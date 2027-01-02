import { describe, expect, it } from 'vitest'
import {
  buildNativeChatPickerItems,
  preferredNativeChatPickerIndex
} from '../composer/native-chat-picker-items'
import { withNativeChatOrcaCommands } from './native-chat-orca-commands'

const copy = { resume: 'Open Agent Session History' }

describe('withNativeChatOrcaCommands', () => {
  it('aliases /new to host clear when the catalog has no /new command', () => {
    const rows = withNativeChatOrcaCommands(
      [
        { name: 'clear', description: 'Clear conversation context' },
        { name: 'compact', description: 'Compact conversation context' }
      ],
      copy
    )
    expect(rows.find((row) => row.name === 'clear')).toEqual({
      name: 'clear',
      description: 'Clear conversation context',
      aliases: ['new']
    })
    expect(rows.find((row) => row.name === 'compact')?.aliases).toBeUndefined()
  })

  it('keeps aliases the clear row already carries', () => {
    const rows = withNativeChatOrcaCommands(
      [{ name: 'clear', description: 'Clear', aliases: ['reset'] }],
      copy
    )
    expect(rows.find((row) => row.name === 'clear')?.aliases).toEqual(['reset', 'new'])
  })

  it('leaves clear alone when the catalog already offers a /new command', () => {
    const rows = withNativeChatOrcaCommands(
      [
        { name: 'new', description: 'Start a new chat', orcaOwned: true },
        { name: 'clear', description: 'Clear conversation context' }
      ],
      copy
    )
    expect(rows.find((row) => row.name === 'clear')?.aliases).toBeUndefined()
    expect(rows.filter((row) => row.name === 'new')).toHaveLength(1)
  })

  it('adds nothing when the catalog has no clear row', () => {
    const rows = withNativeChatOrcaCommands(
      [{ name: 'model', description: 'Choose the model' }],
      copy
    )
    expect(rows).toEqual([
      { name: 'model', description: 'Choose the model' },
      { name: 'resume', description: copy.resume, aliases: ['sessions'], orcaOwned: true }
    ])
  })

  it('surfaces /clear when the picker queries new, without outranking an exact /new skill', () => {
    const rows = withNativeChatOrcaCommands(
      [{ name: 'clear', description: 'Clear conversation context' }],
      copy
    )
    const skill = {
      id: 'skill:new',
      name: 'new',
      description: 'Start a new chat',
      directoryPath: '/tmp/skills/new',
      skillFilePath: '/tmp/skills/new/SKILL.md',
      rootPath: '/tmp/skills',
      sourceKind: 'home' as const,
      sourceLabel: '~/.agents/skills',
      providers: ['agent-skills'],
      installed: true,
      updatedAt: null
    }
    const commandsOnly = buildNativeChatPickerItems(rows, [], 'new', '/')
    expect(commandsOnly.map((item) => item.token)).toEqual(['/clear'])
    const withSkill = buildNativeChatPickerItems(rows, [skill], 'new', '/')
    expect(withSkill.map((item) => item.token)).toEqual(['/clear', '/new'])
    expect(preferredNativeChatPickerIndex(withSkill, 'new')).toBe(1)
  })
})
