import { describe, expect, it } from 'vitest'
import {
  hookEntriesFor,
  hookEntryRunsFor,
  pluginHookContributionSchema
} from './plugin-hook-contribution'

describe('hook contribution launchKinds', () => {
  it('is accepted on agent.launch.before and refused elsewhere', () => {
    expect(
      pluginHookContributionSchema.safeParse({
        event: 'agent.launch.before',
        launchKinds: ['new', 'resume', 'restore']
      }).success
    ).toBe(true)
    expect(
      pluginHookContributionSchema.safeParse({
        event: 'agent.prompt.before',
        launchKinds: ['new']
      }).success
    ).toBe(false)
  })

  it('refuses an empty list or a repeated kind', () => {
    for (const launchKinds of [[], ['resume', 'resume']]) {
      expect(
        pluginHookContributionSchema.safeParse({ event: 'agent.launch.before', launchKinds })
          .success
      ).toBe(false)
    }
  })

  it('runs a hook entry only for the launch kinds it lists', () => {
    const entry = { event: 'agent.launch.before' as const }
    expect(hookEntryRunsFor(entry, 'agent.launch.before', { launchKind: 'new' })).toBe(true)
    expect(hookEntryRunsFor(entry, 'agent.launch.before', { launchKind: 'resume' })).toBe(false)
    expect(
      hookEntryRunsFor({ ...entry, launchKinds: ['resume'] }, 'agent.launch.before', {
        launchKind: 'resume'
      })
    ).toBe(true)
    expect(
      hookEntryRunsFor({ ...entry, launchKinds: ['resume'] }, 'agent.launch.before', {
        launchKind: 'new'
      })
    ).toBe(false)
    // An event written before the field is a new launch.
    expect(hookEntryRunsFor(entry, 'agent.launch.before', {})).toBe(true)
    expect(hookEntryRunsFor({ ...entry, launchKinds: ['resume'] }, 'agent.launch.before', {})).toBe(
      false
    )
    expect(
      hookEntriesFor([entry, { event: 'terminal.send' as const }], 'agent.launch.before', {
        launchKind: 'new'
      })
    ).toEqual([entry])
  })
})
