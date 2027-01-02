import { describe, expect, it } from 'vitest'
import {
  botFallbackFields,
  botFallbackMode,
  effectiveBotFallbackEntries,
  parseBotFallbackAgents,
  remainingBotFallbackEntries
} from './bot-fallback-agents'
import { applyBotUpdates } from '../rpc-contract/bots-params'
import { makeTestBot } from './core/bot.test-fixture'

const shared = { sharedFallbackAgents: ['gemini', 'claude', 'grok'] }
const named = (...agents: string[]) => agents.map((agent) => ({ agent }))
const opusHigh = { agent: 'claude', model: 'opus', effort: 'high' } as const
const sonnet = { agent: 'claude', model: 'sonnet' } as const

describe('bot fallback agents', () => {
  it('resolves shared, own, off, and a list saved before modes', () => {
    const own = { agent: 'claude', fallbackMode: 'own', fallbackAgents: ['codex'] } as const
    expect(effectiveBotFallbackEntries({ agent: 'claude' }, shared)).toEqual(
      named('gemini', 'grok')
    )
    expect(effectiveBotFallbackEntries(own, shared)).toEqual(named('codex'))
    expect(effectiveBotFallbackEntries({ ...own, fallbackMode: 'off' }, shared)).toEqual([])
    const legacy = { agent: 'claude', fallbackAgents: ['kimi'] } as const
    expect(botFallbackMode(legacy)).toBe('own')
    expect(effectiveBotFallbackEntries(legacy, shared)).toEqual(named('kimi'))
    expect(botFallbackMode({ fallbackAgents: [] })).toBe('shared')
  })

  it('skips the primary agent on its model, but not another model of it', () => {
    const bot = {
      agent: 'claude',
      launch: { model: 'opus' },
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [
        { agent: 'claude', model: 'opus' },
        sonnet,
        { agent: 'claude' },
        { agent: 'codex' }
      ]
    } as const
    // An entry without a model names the agent itself, as lists saved before models did.
    expect(effectiveBotFallbackEntries(bot, shared)).toEqual([sonnet, { agent: 'codex' }])
  })

  it('only ever moves forward through primary then fallbacks, by agent and model', () => {
    const bot = {
      agent: 'claude',
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [opusHigh, sonnet, { agent: 'codex' }]
    } as const
    expect(remainingBotFallbackEntries(bot, { agent: 'claude' })).toEqual([
      opusHigh,
      sonnet,
      { agent: 'codex' }
    ])
    expect(remainingBotFallbackEntries(bot, { agent: 'claude', model: 'opus' })).toEqual([
      sonnet,
      { agent: 'codex' }
    ])
    expect(remainingBotFallbackEntries(bot, { agent: 'claude', model: 'sonnet' })).toEqual(
      named('codex')
    )
    expect(remainingBotFallbackEntries(bot, { agent: 'codex' })).toEqual([])
    expect(remainingBotFallbackEntries(bot, { agent: 'cursor' })).toEqual([])
    // A default model the host wrote out since sits at the default entry, not back at the first.
    const mixed = {
      agent: 'gemini',
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [opusHigh, { agent: 'claude' }, sonnet, { agent: 'codex' }]
    } as const
    expect(remainingBotFallbackEntries(mixed, { agent: 'claude', model: 'haiku' })).toEqual([
      sonnet,
      { agent: 'codex' }
    ])
    // On the primary's own default, a later entry naming that same model is not where it sits.
    const onDefault = { agent: 'claude', model: 'sonnet' }
    expect(remainingBotFallbackEntries(bot, onDefault, undefined, 'primary')).toEqual([
      opusHigh,
      { agent: 'codex' }
    ])
    const sharedBot = { agent: 'claude' } as const
    expect(remainingBotFallbackEntries(sharedBot, { agent: 'gemini' }, shared)).toEqual(
      named('grok')
    )
    expect(remainingBotFallbackEntries(sharedBot, { agent: 'claude' })).toEqual([])
  })

  it('finds a chat’s place among entries of one model by effort', () => {
    const low = { agent: 'claude', model: 'opus', effort: 'low' } as const
    const bot = {
      agent: 'codex',
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'gemini'],
      fallbackEntries: [low, { agent: 'gemini' }, opusHigh]
    } as const
    expect(remainingBotFallbackEntries(bot, opusHigh)).toEqual([])
    expect(remainingBotFallbackEntries(bot, low)).toEqual([{ agent: 'gemini' }])
  })

  it('saves agent names for older hosts and models beside them only when needed', () => {
    expect(botFallbackFields('shared', ['codex'])).toEqual({ fallbackMode: 'shared' })
    expect(botFallbackFields('off', ['codex'])).toEqual({ fallbackMode: 'off' })
    expect(botFallbackFields('own', ['codex', 'codex', 'claude'])).toEqual({
      fallbackMode: 'own',
      fallbackAgents: ['codex', 'claude']
    })
    expect(botFallbackFields('own', [opusHigh, sonnet, 'codex', sonnet])).toEqual({
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [opusHigh, sonnet, { agent: 'codex' }]
    })
    const bot = makeTestBot({ agent: 'claude', fallbackMode: 'own', fallbackAgents: ['codex'] })
    const offed = applyBotUpdates(bot, { fallbackMode: 'off' })
    expect([offed.fallbackMode, offed.fallbackAgents]).toEqual(['off', undefined])
    // A client from before modes sends only the list.
    const listed = applyBotUpdates(offed, { fallbackAgents: ['gemini'] })
    expect([listed.fallbackMode, listed.fallbackAgents]).toEqual(['own', ['gemini']])
    expect(applyBotUpdates(listed, { fallbackAgents: [] }).fallbackMode).toBe('off')
    const modeled = applyBotUpdates(listed, { fallbackEntries: [opusHigh, { agent: 'gemini' }] })
    expect([modeled.fallbackAgents, modeled.fallbackEntries]).toEqual([
      ['claude', 'gemini'],
      [opusHigh, { agent: 'gemini' }]
    ])
    // An unrelated update keeps the models; agent names alone (an older client) replace them.
    expect(applyBotUpdates(modeled, { name: 'renamed' }).fallbackEntries).toEqual(
      modeled.fallbackEntries
    )
    // A model a newer Orca saved, which this build's catalog does not list, survives a rename.
    const newer = {
      ...modeled,
      fallbackEntries: [{ agent: 'gemini', model: 'gemini-9-ultra' } as const]
    }
    expect(applyBotUpdates(newer, { name: 'renamed' }).fallbackEntries).toEqual(
      newer.fallbackEntries
    )
    const older = applyBotUpdates(modeled, { fallbackAgents: ['codex'] })
    expect([older.fallbackAgents, older.fallbackEntries]).toEqual([['codex'], undefined])
  })

  it('reads models only while their agents match the names an older host may have rewritten', () => {
    const saved = {
      agent: 'gemini',
      fallbackMode: 'own',
      fallbackEntries: [opusHigh, sonnet]
    } as const
    expect(effectiveBotFallbackEntries({ ...saved, fallbackAgents: ['claude'] }, null)).toEqual([
      opusHigh,
      sonnet
    ])
    expect(effectiveBotFallbackEntries({ ...saved, fallbackAgents: ['codex'] }, null)).toEqual(
      named('codex')
    )
  })

  it('parses the CLI value: shared, none, or an own list of agent[:model[@effort]]', () => {
    expect(parseBotFallbackAgents('Codex, gemini')).toEqual({
      mode: 'own',
      entries: named('codex', 'gemini')
    })
    expect(parseBotFallbackAgents('claude:opus@high,claude:sonnet,codex')).toEqual({
      mode: 'own',
      entries: [opusHigh, sonnet, { agent: 'codex' }]
    })
    expect(parseBotFallbackAgents('none')).toEqual({ mode: 'off' })
    expect(parseBotFallbackAgents('shared')).toEqual({ mode: 'shared' })
    expect(parseBotFallbackAgents('codex,nope')).toMatchObject({ unknown: 'nope' })
  })
})
