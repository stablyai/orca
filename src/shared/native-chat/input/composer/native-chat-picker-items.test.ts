import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill } from '../../../skills/discovery/skills'
import { withNativeChatRestartCommands } from '../commands/native-chat-restart-command'
import {
  buildNativeChatPickerItems,
  preferredNativeChatPickerIndex
} from './native-chat-picker-items'

function skill(name: string, folder: string, description: string | null = null): DiscoveredSkill {
  const directoryPath = `/Users/me/${folder}/${name}`
  return {
    id: `skill:${folder}:${name}`,
    name,
    description,
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: '~/.agents/skills',
    rootPath: `/Users/me/${folder}`,
    directoryPath,
    skillFilePath: `${directoryPath}/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

describe('buildNativeChatPickerItems', () => {
  it('ranks a skill named decomposed (NFD) by macOS in the same tiers as composed names', () => {
    const decomposed = '한글'.normalize('NFD')
    const items = buildNativeChatPickerItems(
      [],
      [skill('한글', 'terminal'), skill('한글도구', 'terminal'), skill(decomposed, 'finder')],
      '한글',
      '/'
    )
    expect(items.map((item) => item.token)).toEqual(['/한글', `/${decomposed}`, '/한글도구'])
  })

  it('prefers an exact decomposed (NFD) name over a longer composed name in a $ list', () => {
    const decomposed = 'café'.normalize('NFD')
    const items = buildNativeChatPickerItems(
      [],
      [skill('café-more', 'terminal', 'café helper'), skill(decomposed, 'finder')],
      'café',
      '$',
      undefined,
      undefined,
      '$'
    )
    expect(preferredNativeChatPickerIndex(items, 'café')).toBe(0)
    expect(items[0]?.token).toBe(`$${decomposed}`)
  })

  it('finds a custom command named decomposed (NFD) by typed composed text', () => {
    const decomposed = '한글'.normalize('NFD')
    const items = buildNativeChatPickerItems([{ name: decomposed }], [], '한글', '/')
    expect(items.map((item) => item.token)).toEqual([`/${decomposed}`])
  })

  it("keeps a disk-found restart skill Claude reports unclassified beside Orca's /restart", () => {
    const commands = withNativeChatRestartCommands(
      [{ name: 'restart', kindUnspecified: true }],
      'Restart the agent'
    )
    const items = buildNativeChatPickerItems(
      commands,
      [skill('restart', '.agents/skills')],
      'restart',
      '/',
      []
    )
    expect(items.map((item) => [item.kind, item.token])).toEqual([
      ['command', '/restart'],
      ['skill', '/restart']
    ])
    expect(items[0]).toMatchObject({ orcaOwned: true })
  })
})
