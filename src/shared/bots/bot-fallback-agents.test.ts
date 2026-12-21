import { describe, expect, it } from 'vitest'
import {
  botFallbackFields,
  botFallbackMode,
  effectiveBotFallbackAgents,
  parseBotFallbackAgents,
  remainingBotFallbackAgents
} from './bot-fallback-agents'
import { readSharedFallbackAgents } from '../settings/shared-fallback-agents'
import { applyBotUpdates } from '../rpc-contract/bots-params'
import { makeTestBot } from './bot.test-fixture'

const shared = { sharedFallbackAgents: ['gemini', 'claude', 'grok'] }

describe('bot fallback agents', () => {
  it('reads the shared list as known agents, once each, at most five', () => {
    expect(
      readSharedFallbackAgents({
        sharedFallbackAgents: [
          'codex',
          'future-agent',
          'codex',
          'gemini',
          'grok',
          'kimi',
          'kiro',
          'goose'
        ]
      })
    ).toEqual(['codex', 'gemini', 'grok', 'kimi', 'kiro'])
    expect(readSharedFallbackAgents({})).toEqual([])
    expect(readSharedFallbackAgents(null)).toEqual([])
  })

  it('resolves shared, own, off, and a list saved before modes', () => {
    const own = { agent: 'claude', fallbackMode: 'own', fallbackAgents: ['codex'] } as const
    expect(effectiveBotFallbackAgents({ agent: 'claude' }, shared)).toEqual(['gemini', 'grok'])
    expect(effectiveBotFallbackAgents(own, shared)).toEqual(['codex'])
    expect(effectiveBotFallbackAgents({ ...own, fallbackMode: 'off' }, shared)).toEqual([])
    const legacy = { agent: 'claude', fallbackAgents: ['kimi'] } as const
    expect(botFallbackMode(legacy)).toBe('own')
    expect(effectiveBotFallbackAgents(legacy, shared)).toEqual(['kimi'])
    expect(botFallbackMode({ fallbackAgents: [] })).toBe('shared')
  })

  it('skips the primary agent instead of refusing a list that names it', () => {
    expect(
      effectiveBotFallbackAgents(
        { agent: 'gemini', fallbackMode: 'own', fallbackAgents: ['codex', 'gemini', 'grok'] },
        shared
      )
    ).toEqual(['codex', 'grok'])
    expect(effectiveBotFallbackAgents({ agent: 'claude' }, shared)).not.toContain('claude')
  })

  it('only ever moves forward through primary then fallbacks', () => {
    const bot = { agent: 'claude' } as const
    expect(remainingBotFallbackAgents(bot, 'claude', shared)).toEqual(['gemini', 'grok'])
    expect(remainingBotFallbackAgents(bot, 'gemini', shared)).toEqual(['grok'])
    expect(remainingBotFallbackAgents(bot, 'grok', shared)).toEqual([])
    expect(remainingBotFallbackAgents(bot, 'cursor', shared)).toEqual([])
    expect(remainingBotFallbackAgents(bot, 'claude')).toEqual([])
  })

  it('saves a list only in own mode, so an older host reads shared and off as none', () => {
    expect(botFallbackFields('shared', ['codex'])).toEqual({ fallbackMode: 'shared' })
    expect(botFallbackFields('off', ['codex'])).toEqual({ fallbackMode: 'off' })
    expect(botFallbackFields('own', ['codex', 'codex', 'claude'])).toEqual({
      fallbackMode: 'own',
      fallbackAgents: ['codex', 'claude']
    })
    const bot = makeTestBot({ agent: 'claude', fallbackMode: 'own', fallbackAgents: ['codex'] })
    const offed = applyBotUpdates(bot, { fallbackMode: 'off' })
    expect([offed.fallbackMode, offed.fallbackAgents]).toEqual(['off', undefined])
    // A client from before modes sends only the list.
    const listed = applyBotUpdates(offed, { fallbackAgents: ['gemini'] })
    expect([listed.fallbackMode, listed.fallbackAgents]).toEqual(['own', ['gemini']])
    expect(applyBotUpdates(listed, { fallbackAgents: [] }).fallbackMode).toBe('off')
    // The primary moving onto a listed agent keeps the list; that agent is skipped when moving.
    const moved = applyBotUpdates(listed, { agent: 'gemini' })
    expect(moved.fallbackAgents).toEqual(['gemini'])
    expect(effectiveBotFallbackAgents(moved, shared)).toEqual([])
  })

  it('parses the CLI value: shared, none, or an own list', () => {
    expect(parseBotFallbackAgents('Codex, gemini')).toEqual({
      mode: 'own',
      agents: ['codex', 'gemini']
    })
    expect(parseBotFallbackAgents('none')).toEqual({ mode: 'off' })
    expect(parseBotFallbackAgents('shared')).toEqual({ mode: 'shared' })
    expect(parseBotFallbackAgents('codex,nope')).toEqual({ unknown: 'nope' })
  })
})
