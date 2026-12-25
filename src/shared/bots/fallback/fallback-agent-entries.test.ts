import { expect, it } from 'vitest'
import {
  fallbackEffortChoices,
  fallbackEntryTarget,
  fallbackModelRefusal,
  readSharedFallbackEntries,
  readSharedWorkerFallbackEntries,
  sharedFallbackSettingsUpdate,
  sharedFallbackSettingWrite,
  withUnknownSharedFallbackEntries
} from './fallback-agent-entries'
import { formatFallbackEntry, parseFallbackEntryList } from './fallback-agent-entry-spec'
import { FALLBACK_AGENT_CHOICES } from './shared-fallback-agents'

const parse = (raw: string) => parseFallbackEntryList(raw, FALLBACK_AGENT_CHOICES)

it('reads agent names and entries: known agents and models, one of each, at most five', () => {
  expect(
    readSharedFallbackEntries({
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
  ).toEqual(['codex', 'gemini', 'grok', 'kimi', 'kiro'].map((agent) => ({ agent })))
  expect(readSharedFallbackEntries({})).toEqual([])
  expect(
    readSharedFallbackEntries({
      sharedFallbackAgents: ['claude', 'gemini'],
      sharedFallbackEntries: [
        { agent: 'claude', model: 'opus', effort: 'nope' },
        { agent: 'claude', model: 'opus' },
        { agent: 'gemini', model: 'gemini-2.5-pro', effort: 'high' },
        { agent: 'gemini', model: 'not-a-gemini-model' },
        'gemini'
      ]
    })
  ).toEqual([
    // An effort the model does not offer is cleared; a model the agent lacks drops its entry.
    { agent: 'claude', model: 'opus' },
    { agent: 'gemini', model: 'gemini-2.5-pro' },
    { agent: 'gemini' }
  ])
})

it('saves entries with the agent names an older host reads, and lets names alone win', () => {
  const entries = [{ agent: 'claude', model: 'opus', effort: 'high' }, { agent: 'claude' }, 'codex']
  expect(sharedFallbackSettingWrite({ sharedFallbackEntries: entries })).toEqual({
    sharedFallbackAgents: ['claude', 'codex'],
    sharedFallbackEntries: [
      { agent: 'claude', model: 'opus', effort: 'high' },
      { agent: 'claude' },
      { agent: 'codex' }
    ]
  })
  expect(sharedFallbackSettingWrite({ sharedFallbackAgents: ['codex', 'codex'] })).toEqual({
    sharedFallbackAgents: ['codex'],
    sharedFallbackEntries: []
  })
})

it('keeps a newer host’s agent ids on a write, which readers then drop', () => {
  const written = sharedFallbackSettingWrite({ sharedFallbackAgents: ['codex', 'future-agent'] })
  expect(written).toEqual({
    sharedFallbackAgents: ['codex', 'future-agent'],
    sharedFallbackEntries: []
  })
  expect(readSharedFallbackEntries(written)).toEqual([{ agent: 'codex' }])
  const entries = [
    { agent: 'future-agent', model: 'm1', effort: 'max' },
    { agent: 'claude', model: 'opus' }
  ]
  expect(sharedFallbackSettingWrite({ sharedFallbackEntries: entries })).toEqual({
    sharedFallbackAgents: ['future-agent', 'claude'],
    sharedFallbackEntries: entries
  })
})

it('starts workers on a copy of the bot-chat list, then keeps the two lists apart', () => {
  type Saved = Parameters<typeof sharedFallbackSettingsUpdate>[1]
  const save = (saved: Saved, updates: Saved): Saved => ({
    ...saved,
    ...sharedFallbackSettingsUpdate(updates, saved)
  })
  // A host that only had the one combined list.
  let host: Saved = {
    sharedFallbackAgents: ['codex', 'claude'],
    sharedFallbackEntries: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }]
  }
  const combined = [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }]
  expect(readSharedWorkerFallbackEntries(host)).toEqual(combined)

  host = save(host, { sharedFallbackEntries: [{ agent: 'gemini' }] })
  expect(readSharedFallbackEntries(host)).toEqual([{ agent: 'gemini' }])
  expect(readSharedWorkerFallbackEntries(host)).toEqual(combined)

  host = save(host, { sharedWorkerFallbackEntries: [{ agent: 'claude', model: 'sonnet' }] })
  expect(readSharedWorkerFallbackEntries(host)).toEqual([{ agent: 'claude', model: 'sonnet' }])
  expect(readSharedFallbackEntries(host)).toEqual([{ agent: 'gemini' }])

  host = save(host, { sharedFallbackAgents: [] })
  expect(readSharedFallbackEntries(host)).toEqual([])
  expect(readSharedWorkerFallbackEntries(host)).toEqual([{ agent: 'claude', model: 'sonnet' }])

  // A worker list saved first leaves the chat list as it was, and an empty one stays empty.
  let fresh: Saved = { sharedFallbackAgents: ['codex'] }
  fresh = save(fresh, { sharedWorkerFallbackEntries: [] })
  expect(readSharedWorkerFallbackEntries(fresh)).toEqual([])
  expect(readSharedFallbackEntries(fresh)).toEqual([{ agent: 'codex' }])
  expect(readSharedWorkerFallbackEntries({})).toEqual([])
})

it('parses agent[:model[@effort]] and keeps ":" and "@" inside model ids', () => {
  expect(parse('claude:opus@high, claude:sonnet codex')).toEqual({
    entries: [
      { agent: 'claude', model: 'opus', effort: 'high' },
      { agent: 'claude', model: 'sonnet' },
      { agent: 'codex' }
    ]
  })
  expect(parse('opencode:ollama/qwen3:8b,opencode:vertex/model@20250514')).toEqual({
    entries: [
      { agent: 'opencode', model: 'ollama/qwen3:8b' },
      { agent: 'opencode', model: 'vertex/model@20250514' }
    ]
  })
  expect(parse('nope:opus')).toMatchObject({ unknownAgent: 'nope' })
  expect(parse('gemini:opus')).toMatchObject({ error: expect.stringContaining('no model "opus"') })
  expect(parse('gemini:gemini-2.5-pro@high')).toMatchObject({
    error: expect.stringContaining('does not offer effort "high"')
  })
  expect(parse('opencode:openai/gpt-5@high')).toEqual({
    entries: [{ agent: 'opencode', model: 'openai/gpt-5', effort: 'high' }]
  })
  expect(parse('opencode:openai/gpt-5@turbo')).toMatchObject({
    error: expect.stringContaining('does not offer effort "turbo"')
  })
  expect(fallbackModelRefusal('constructor', 'any-model')).toBeUndefined()
  expect(parse('claude:')).toMatchObject({ error: expect.stringContaining('names no model') })
  expect(parse('claude:opus,claude:opus')).toMatchObject({
    error: 'List each agent and model once.'
  })
  expect(parse('codex,gemini,grok,kimi,kiro,goose')).toMatchObject({
    error: 'List at most 5 fallback agents.'
  })
})

it('prints every entry so the parser reads it back, models ending in "@word" included', () => {
  const entries = [
    { agent: 'opencode' as const, model: 'vertex/model@latest' },
    { agent: 'opencode' as const, model: 'odd@' },
    { agent: 'claude' as const, model: 'claude-next@preview', effort: 'high' },
    { agent: 'claude' as const, model: 'opus', effort: 'high' },
    { agent: 'codex' as const }
  ]
  expect(parse(entries.map(formatFallbackEntry).join(','))).toEqual({ entries })
})

it('builds the move target from the entry, with no options for the default model', () => {
  expect(fallbackEntryTarget({ agent: 'codex' })).toEqual({ agent: 'codex' })
  expect(fallbackEntryTarget({ agent: 'claude', model: 'opus', effort: 'high' })).toEqual({
    agent: 'claude',
    options: { model: 'opus', effort: 'high' }
  })
})

it('keeps a newer host’s saved agents when the editor saves its known-agent list', () => {
  const saved = sharedFallbackSettingWrite({
    sharedFallbackEntries: [{ agent: 'codex' }, { agent: 'future-agent', model: 'm1' }]
  })
  const edited = [{ agent: 'codex' as const }, { agent: 'gemini' as const }]
  expect(
    sharedFallbackSettingWrite({
      sharedFallbackEntries: withUnknownSharedFallbackEntries(saved, edited)
    })
  ).toEqual({
    sharedFallbackAgents: ['codex', 'gemini', 'future-agent'],
    sharedFallbackEntries: [
      { agent: 'codex' },
      { agent: 'gemini' },
      { agent: 'future-agent', model: 'm1' }
    ]
  })
  const namesOnly = { sharedFallbackAgents: ['codex', 'future-agent'] }
  expect(withUnknownSharedFallbackEntries(namesOnly, edited)).toEqual([
    ...edited,
    { agent: 'future-agent' }
  ])
})

it('offers the launch-only efforts of an unlisted model in the effort picker', () => {
  expect(fallbackEffortChoices('opencode', 'openai/gpt-5').map((choice) => choice.value)).toEqual(
    expect.arrayContaining(['high', 'default'])
  )
})

it('drops only the entry whose model this build refuses, and copies a malformed list as empty', () => {
  const saved = {
    sharedFallbackAgents: ['claude', 'gemini'],
    sharedFallbackEntries: [
      { agent: 'claude', model: 'opus', effort: 'high' },
      { agent: 'gemini', model: 'not-a-gemini-model' }
    ]
  }
  expect(readSharedFallbackEntries(saved)).toEqual([
    { agent: 'claude', model: 'opus', effort: 'high' }
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hand-edited profile can hold anything here.
  const malformed = { sharedFallbackAgents: 7, sharedFallbackEntries: {} } as never
  expect(sharedFallbackSettingsUpdate({ sharedFallbackEntries: [] }, malformed)).toMatchObject({
    sharedWorkerFallbackAgents: [],
    sharedWorkerFallbackEntries: []
  })
})

it('prints a model holding separators so the parser reads one entry back', () => {
  const entries = [
    { agent: 'opencode' as const, model: 'local/a,b c' },
    { agent: 'opencode' as const, model: 'local\\models\\x', effort: 'high' },
    { agent: 'opencode' as const, model: 'local/edge ' },
    { agent: 'codex' as const }
  ]
  expect(parse(entries.map(formatFallbackEntry).join(','))).toEqual({ entries })
})
