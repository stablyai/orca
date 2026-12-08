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
})
