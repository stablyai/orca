import { describe, expect, it } from 'vitest'
import { findOptionOccurrence } from './command-option-occurrence'
import {
  agentRequiredValueOptions,
  removeAgentArgOption
} from '../agent-session/options/launch/agent-session-option-agent-args'

describe('findOptionOccurrence', () => {
  it('does not let a short alias prefix-match a different known value option', () => {
    const agyRequired = agentRequiredValueOptions('antigravity')
    expect(
      findOptionOccurrence(['-project', 'myproj', '-p', 'hi'], ['-p', '--p'], true, agyRequired)
    ).toEqual({
      index: 2,
      consumed: 2,
      value: 'hi'
    })
    expect(
      findOptionOccurrence(
        ['-project=myproj', '-p', 'hi'],
        ['-p', '--p'],
        true,
        agyRequired
      )
    ).toEqual({
      index: 1,
      consumed: 2,
      value: 'hi'
    })
    expect(
      removeAgentArgOption('antigravity', ['-project', 'myproj', '-p', 'hi'], ['-p', '--p'])
    ).toEqual(['-project', 'myproj'])
  })

  it('prefers exact and assigned aliases over packed short-flag prefixes', () => {
    expect(findOptionOccurrence(['-print', '--help'], ['-p', '-print'], true)).toEqual({
      index: 0,
      consumed: 1,
      value: undefined
    })
    expect(findOptionOccurrence(['-print=json'], ['-p', '-print'], true)).toEqual({
      index: 0,
      consumed: 1,
      value: 'json'
    })
    expect(findOptionOccurrence(['-mfoo'], ['-m', '--model'], true)).toEqual({
      index: 0,
      consumed: 1,
      value: 'foo'
    })
  })

  it('disables packed short-flag matching when takesValue is false', () => {
    expect(findOptionOccurrence(['-project', 'myproj'], ['-p'], true, [], 0, false)).toBeNull()
    expect(findOptionOccurrence(['-p', 'myproj'], ['-p'], true, [], 0, false)).toEqual({
      index: 0,
      consumed: 1,
      value: undefined
    })
    expect(findOptionOccurrence(['--flag=false'], ['--flag'], true, [], 0, false)).toEqual({
      index: 0,
      consumed: 1,
      value: 'false'
    })
  })
})
