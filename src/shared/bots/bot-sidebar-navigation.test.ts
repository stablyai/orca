import { describe, expect, it } from 'vitest'
import {
  resolveSteppedBotIndex,
  type BotNavigationEntry
} from './bot-sidebar-navigation'

const entries: BotNavigationEntry[] = [
  { kind: 'bot', homeId: 'folder:a' },
  { kind: 'group', homeId: 'folder:g' },
  { kind: 'bot', homeId: 'folder:b' },
  { kind: 'bot', homeId: 'folder:c' }
]

describe('resolveSteppedBotIndex', () => {
  it('steps between bots in sidebar order and skips groups', () => {
    expect(resolveSteppedBotIndex(entries, 'folder:a', 'down')).toBe(2)
    expect(resolveSteppedBotIndex(entries, 'folder:b', 'down')).toBe(3)
    expect(resolveSteppedBotIndex(entries, 'folder:c', 'up')).toBe(2)
    expect(resolveSteppedBotIndex(entries, 'folder:b', 'up')).toBe(0)
  })

  it('wraps at both ends', () => {
    expect(resolveSteppedBotIndex(entries, 'folder:c', 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, 'folder:a', 'up')).toBe(3)
  })

  it('enters from the matching end when no bot is active', () => {
    expect(resolveSteppedBotIndex(entries, null, 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, null, 'up')).toBe(3)
    expect(resolveSteppedBotIndex(entries, 'folder:hidden', 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, 'folder:hidden', 'up')).toBe(3)
  })

  it('ignores group rows as the active home', () => {
    expect(resolveSteppedBotIndex(entries, 'folder:g', 'down')).toBe(0)
    expect(resolveSteppedBotIndex(entries, 'folder:g', 'up')).toBe(3)
  })

  it('returns -1 without bot rows', () => {
    expect(resolveSteppedBotIndex([], null, 'down')).toBe(-1)
    expect(
      resolveSteppedBotIndex([{ kind: 'group', homeId: 'folder:g' }], 'folder:g', 'down')
    ).toBe(-1)
  })
})
