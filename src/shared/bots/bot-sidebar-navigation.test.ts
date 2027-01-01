import { describe, expect, it } from 'vitest'
import {
  resolveSteppedBotIndex,
  type ActiveBotHome,
  type BotNavigationEntry
} from './bot-sidebar-navigation'

const entries: BotNavigationEntry[] = [
  { kind: 'bot', homeId: 'folder:a', hostId: 'local' },
  { kind: 'group', homeId: 'folder:g', hostId: 'local' },
  { kind: 'bot', homeId: 'folder:b', hostId: 'local' },
  { kind: 'bot', homeId: 'folder:c', hostId: 'local' }
]

const active = (homeId: string | null, hostId: string | null = 'local'): ActiveBotHome | null =>
  homeId === null ? null : { homeId, hostId }

describe('resolveSteppedBotIndex', () => {
  it('steps between bots in sidebar order and skips groups', () => {
    expect(resolveSteppedBotIndex(entries, active('folder:a'), 'down')).toBe(2)
    expect(resolveSteppedBotIndex(entries, active('folder:b'), 'down')).toBe(3)
    expect(resolveSteppedBotIndex(entries, active('folder:c'), 'up')).toBe(2)
    expect(resolveSteppedBotIndex(entries, active('folder:b'), 'up')).toBe(0)
  })

  it('wraps at both ends', () => {
    expect(resolveSteppedBotIndex(entries, active('folder:c'), 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, active('folder:a'), 'up')).toBe(3)
  })

  it('enters from the matching end when no bot is active', () => {
    expect(resolveSteppedBotIndex(entries, null, 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, null, 'up')).toBe(3)
    expect(resolveSteppedBotIndex(entries, active('folder:hidden'), 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, active('folder:hidden'), 'up')).toBe(3)
  })

  it('ignores group rows as the active home', () => {
    expect(resolveSteppedBotIndex(entries, active('folder:g'), 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, active('folder:g'), 'up')).toBe(3)
  })

  it('returns -1 without bot rows', () => {
    expect(resolveSteppedBotIndex([], null, 'down')).toBe(-1)
    expect(
      resolveSteppedBotIndex(
        [{ kind: 'group', homeId: 'folder:g', hostId: 'local' }],
        active('folder:g'),
        'down'
      )
    ).toBe(-1)
  })

  it('matches the active row by host as well as folder id', () => {
    const twinEntries: BotNavigationEntry[] = [
      { kind: 'bot', homeId: 'folder:a', hostId: 'host-1' },
      { kind: 'bot', homeId: 'folder:a', hostId: 'host-2' },
      { kind: 'bot', homeId: 'folder:c', hostId: 'host-2' }
    ]
    expect(resolveSteppedBotIndex(twinEntries, active('folder:a', 'host-1'), 'down')).toBe(1)
    expect(resolveSteppedBotIndex(twinEntries, active('folder:a', 'host-2'), 'down')).toBe(2)
    expect(resolveSteppedBotIndex(twinEntries, active('folder:a', 'host-2'), 'up')).toBe(0)
    // A profile without a known host still follows the folder id.
    expect(resolveSteppedBotIndex(twinEntries, active('folder:a', null), 'down')).toBe(1)
  })
})
