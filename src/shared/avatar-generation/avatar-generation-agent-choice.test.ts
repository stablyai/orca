import { describe, expect, it } from 'vitest'
import { pickAvatarAgent } from './avatar-generation-agent-choice'

describe('pickAvatarAgent', () => {
  it('skips signed-out chosen or remembered agents for a ready one, and returns null when none are ready', () => {
    const mixed = [
      { agent: 'codex', status: 'ready' },
      { agent: 'antigravity', status: 'signed-out' }
    ] as const
    expect(pickAvatarAgent(mixed, null, 'antigravity')).toBe('codex')
    expect(pickAvatarAgent(mixed, 'antigravity', 'antigravity')).toBe('codex')

    const allReady = [
      { agent: 'codex', status: 'ready' },
      { agent: 'grok', status: 'ready' },
      { agent: 'antigravity', status: 'ready' }
    ] as const
    expect(pickAvatarAgent(allReady, 'grok', 'antigravity')).toBe('grok')
    expect(pickAvatarAgent(allReady, null, 'antigravity')).toBe('antigravity')
    expect(pickAvatarAgent(allReady, null, null)).toBe('codex')

    const allSignedOut = [
      { agent: 'codex', status: 'signed-out' },
      { agent: 'antigravity', status: 'signed-out' }
    ] as const
    expect(pickAvatarAgent(allSignedOut, null, 'antigravity')).toBeNull()
    expect(pickAvatarAgent(allSignedOut, 'codex', 'antigravity')).toBeNull()
    expect(pickAvatarAgent([], null, 'codex')).toBeNull()
  })

  it('waits on a remembered agent still checking, but opens on a ready one without a pick', () => {
    const checking = [
      { agent: 'codex', status: 'ready' },
      { agent: 'antigravity', status: 'checking' }
    ] as const
    expect(pickAvatarAgent(checking, null, 'antigravity')).toBe('antigravity')
    expect(pickAvatarAgent(checking, 'codex', 'antigravity')).toBe('codex')
    expect(pickAvatarAgent(checking, null, null)).toBe('codex')
    expect(pickAvatarAgent([checking[1]], null, null)).toBe('antigravity')
  })
})
