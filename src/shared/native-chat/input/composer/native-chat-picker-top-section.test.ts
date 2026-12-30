import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill, SkillSourceKind } from '../../../skills/discovery/skills'
import { getNativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import { deriveComposerAutocomplete } from './native-chat-composer-autocomplete'
import { preferredNativeChatPickerIndex } from './native-chat-picker-items'
import {
  forgetEditedNativeChatToken,
  moveCountedNativeChatToken,
  rememberCountedNativeChatToken,
  takeCountedNativeChatToken
} from './native-chat-picker-use-lookup'
import type { NativeChatPickerMostUsed } from './native-chat-picker-top-section'
import {
  nativeChatPickerUseKey,
  nativeChatPickerUseTarget,
  normalizeNativeChatPickerUses,
  recordNativeChatPickerUse
} from './native-chat-picker-uses'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const COMMANDS = [{ name: 'clear' }, { name: 'compact' }, { name: 'review' }]

function skill(
  name: string,
  sourceKind: SkillSourceKind = 'home',
  root = '/home/a'
): DiscoveredSkill {
  const directoryPath = `${root}/.claude/skills/${name}`
  const skillFilePath = `${directoryPath}/SKILL.md`
  return {
    id: skillFilePath,
    name,
    description: null,
    providers: ['claude'],
    sourceKind,
    sourceLabel: '',
    rootPath: root,
    directoryPath,
    skillFilePath,
    installed: true,
    updatedAt: null
  }
}

function openMenu(
  skills: DiscoveredSkill[],
  mostUsed?: Partial<NativeChatPickerMostUsed>,
  trigger = '/',
  agent = 'claude'
) {
  const menu = deriveComposerAutocomplete(
    trigger,
    1,
    COMMANDS,
    skills,
    getNativeChatAgentProfile(agent),
    undefined,
    null,
    undefined,
    undefined,
    undefined,
    mostUsed && { uses: [], now: NOW, limit: 3, workspaceId: 'repo-1::/work/a', ...mostUsed }
  )
  if (menu.mode !== 'slash') {
    throw new Error('menu is closed')
  }
  return menu
}

describe('most used Top section', () => {
  it('puts the row Enter runs first when commands and skills mix', () => {
    const menu = openMenu([skill('deploy'), skill('audit')], {
      uses: [
        { key: 'command:review', count: 4, lastUsedAt: NOW - 14 * DAY },
        { key: 'skill:deploy', count: 3, lastUsedAt: NOW },
        { key: 'command:compact', count: 5, lastUsedAt: NOW - 7 * DAY }
      ]
    })
    expect(menu.topCount).toBe(3)
    expect(menu.items.map((item) => item.token)).toEqual([
      '/deploy',
      '/compact',
      '/review',
      '/clear',
      '/audit'
    ])
    expect(menu.items[preferredNativeChatPickerIndex(menu.items, '')]?.token).toBe('/deploy')
  })

  it('lists every row exactly once, also a used one past the row cap', () => {
    const skills = Array.from({ length: 502 }, (_, i) => skill(`s${String(i).padStart(3, '0')}`))
    const plain = openMenu(skills).items.map((item) => item.id)
    const ids = openMenu(skills, {
      uses: [
        { key: 'skill:s501', count: 2, lastUsedAt: NOW },
        { key: 'skill:s000', count: 1, lastUsedAt: NOW },
        { key: 'skill:gone', count: 9, lastUsedAt: NOW }
      ]
    }).items.map((item) => item.id)
    expect(plain).toHaveLength(503)
    expect(plain).not.toContain('skill:s501')
    expect(ids.slice(0, 2)).toEqual(['skill:s501', 'skill:s000'])
    expect(ids).toHaveLength(504)
    expect(new Set(ids)).toEqual(new Set([...plain, 'skill:s501']))
  })

  it('survives damaged saved counts and keeps the list bounded', () => {
    const good = { key: 'skill:deploy', count: 2, lastUsedAt: NOW }
    const damaged = [null, 'x', { key: 'skill:deploy' }, { ...good, count: 'many' }, good]
    expect(normalizeNativeChatPickerUses([...damaged, { ...good, count: 7 }])).toEqual([good])
    expect(normalizeNativeChatPickerUses({ key: 'skill:deploy' })).toEqual([])
    const full = Array.from({ length: 300 }, (_, i) => ({
      key: `skill:s${i}`,
      count: i + 1,
      lastUsedAt: NOW
    }))
    const recorded = recordNativeChatPickerUse(full, 'command:new', NOW)
    expect(recorded).toHaveLength(200)
    expect(recorded[0]).toEqual({ key: 'command:new', count: 1, lastUsedAt: NOW })
    expect(recorded.some((use) => use.key === 'skill:s0')).toBe(false)
  })

  it('keeps same-named skills of different projects and floating folders apart', () => {
    const keyIn = (root: string, workspaceId: string): string => {
      const row = openMenu([skill('deploy', 'repo', root)]).items.find((i) => i.kind === 'skill')
      return nativeChatPickerUseKey(nativeChatPickerUseTarget(row!, workspaceId))
    }
    const used = keyIn('/work/a', 'repo-1::/work/a')
    const uses = [{ key: used, count: 1, lastUsedAt: NOW }]
    const topIn = (root: string, workspaceId: string) =>
      openMenu([skill('deploy', 'repo', root)], { uses, workspaceId }).topCount
    expect(topIn('/work/a-second-worktree', 'repo-1::/work/a-second-worktree')).toBe(1)
    expect(topIn('/work/b', 'repo-2::/work/b')).toBeUndefined()
    expect(keyIn('/tmp/x', 'global-floating-terminal')).not.toBe(
      keyIn('/tmp/y', 'global-floating-terminal')
    )
    const unscanned = (path: string): string =>
      nativeChatPickerUseKey(
        nativeChatPickerUseTarget(
          {
            kind: 'skill',
            id: `skill:${path}`,
            name: 'deploy',
            token: '/deploy',
            description: null,
            sources: [],
            path
          },
          'repo-1::/work/a'
        )
      )
    expect(unscanned('/work/a/.claude/skills/deploy/SKILL.md')).toBe(used)
    expect(unscanned('/home/a/.claude/skills/deploy/SKILL.md')).toBe('skill:deploy')
  })
  it('never puts a row first that was not used or cannot run', () => {
    const codexSkill: DiscoveredSkill = { ...skill('review'), providers: ['codex'] }
    const uses = [{ key: 'command:review', count: 20, lastUsedAt: NOW }]
    const dollar = openMenu([codexSkill], { uses }, '$', 'codex')
    expect(dollar.items.map((item) => item.token)).toEqual(['$review'])
    expect(dollar.topCount).toBeUndefined()
    const refused = openMenu([], { uses, canUse: (item) => item.name !== 'review' })
    expect(refused.topCount).toBeUndefined()
    expect(refused.items.filter((item) => item.name === 'review')).toHaveLength(1)
  })

  it('counts a name once when its text comes back and is sent again', () => {
    rememberCountedNativeChatToken('chat', '/deploy now')
    const putBack = takeCountedNativeChatToken('chat', '/deploy')
    expect(putBack).not.toBeNull()
    expect(takeCountedNativeChatToken('chat', '/deploy')).toBeNull()
    putBack!()
    forgetEditedNativeChatToken('chat', '')
    moveCountedNativeChatToken('chat', 'other', { before: '', after: '/deploy later' })
    expect(takeCountedNativeChatToken('chat', '/deploy')).toBeNull()
    expect(takeCountedNativeChatToken('other', '/deploy')).not.toBeNull()
    rememberCountedNativeChatToken('chat', '/deploy')
    forgetEditedNativeChatToken('chat', '/ship')
    expect(takeCountedNativeChatToken('chat', '/deploy')).toBeNull()
    rememberCountedNativeChatToken('chat', '/deploy old')
    moveCountedNativeChatToken('chat', 'other', {
      before: '/deploy new',
      after: '/deploy new\n/deploy old'
    })
    expect(takeCountedNativeChatToken('other', '/deploy')).toBeNull()
    rememberCountedNativeChatToken('chat', '/compact focus')
    moveCountedNativeChatToken('chat', 'other', { before: '/compact', after: '/compact focus' })
    expect(takeCountedNativeChatToken('other', '/compact')).not.toBeNull()
    rememberCountedNativeChatToken('chat', '/deploy old')
    const refusedLate = takeCountedNativeChatToken('chat', '/deploy')
    forgetEditedNativeChatToken('chat', '/d')
    forgetEditedNativeChatToken('chat', '/deploy new')
    refusedLate!()
    expect(takeCountedNativeChatToken('chat', '/deploy')).toBeNull()
  })
})
