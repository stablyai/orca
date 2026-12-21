import { describe, expect, it } from 'vitest'
import {
  normalizeBotFallbackAgents,
  parseBotFallbackAgents,
  remainingBotFallbackAgents
} from './bot-fallback-agents'

describe('bot fallback agents', () => {
  it('lists agents in order without the primary or repeats', () => {
    expect(normalizeBotFallbackAgents('claude', ['codex', 'claude', 'gemini', 'codex'])).toEqual([
      'codex',
      'gemini'
    ])
  })

  it('keeps at most five fallback agents, the usage-limit hop cap', () => {
    const bot = {
      agent: 'claude',
      fallbackAgents: ['codex', 'gemini', 'grok', 'kimi', 'kiro', 'goose', 'cline']
    } as const
    expect(normalizeBotFallbackAgents(bot.agent, bot.fallbackAgents)).toHaveLength(5)
    expect(remainingBotFallbackAgents(bot, 'kiro')).toEqual([])
  })

  it('only ever moves forward through primary then fallbacks', () => {
    const bot = { agent: 'claude', fallbackAgents: ['codex', 'gemini'] } as const
    expect(remainingBotFallbackAgents(bot, 'claude')).toEqual(['codex', 'gemini'])
    expect(remainingBotFallbackAgents(bot, 'codex')).toEqual(['gemini'])
    expect(remainingBotFallbackAgents(bot, 'gemini')).toEqual([])
    expect(remainingBotFallbackAgents(bot, 'cursor')).toEqual([])
    expect(remainingBotFallbackAgents({ agent: 'claude' }, 'claude')).toEqual([])
  })

  it('parses the CLI list, with none clearing it', () => {
    expect(parseBotFallbackAgents('Codex, gemini')).toEqual({ agents: ['codex', 'gemini'] })
    expect(parseBotFallbackAgents('none')).toEqual({ agents: [] })
    expect(parseBotFallbackAgents('codex,nope')).toEqual({ unknown: 'nope' })
  })
})
