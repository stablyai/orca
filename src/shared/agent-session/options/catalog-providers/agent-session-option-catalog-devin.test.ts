import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import {
  getExtraAgentArgsPlaceholder,
  mergeExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../agent-launch/startup/automation-extra-agent-args'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '../launch/agent-session-option-agent-args'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'
import {
  composeDevinLaunchModel,
  DEVIN_EFFORT_LEVELS,
  parseDevinEffortModelId
} from './agent-session-option-catalog-devin'

describe('DEVIN_LAUNCH_OPTION_CATALOG', () => {
  it('registers devin in the launch catalog and validates worker-start --model and --effort', () => {
    expect(getAgentSessionOptionLaunchCatalog('devin')?.supportsWorkerLaunchPreferences).toBe(true)

    for (const effort of DEVIN_EFFORT_LEVELS) {
      expect(
        checkAgentLaunchModelPreferences({
          agent: 'devin',
          model: 'swe-2-1-medium',
          effort
        })
      ).toEqual({ preferences: { model: 'swe-2-1-medium', effort } })
    }

    expect(
      checkAgentLaunchModelPreferences({
        agent: 'devin',
        model: 'kimi-k2-6'
      })
    ).toEqual({ preferences: { model: 'kimi-k2-6' } })

    const rejected = checkAgentLaunchModelPreferences({
      agent: 'devin',
      model: 'swe-2-1-medium',
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
  })

  it('composes effort into Devin CLI --model flags without emitting an unsupported --effort flag', () => {
    expect(parseDevinEffortModelId('swe-2-1-high')).toEqual({ base: 'swe-2-1', effort: 'high' })
    expect(parseDevinEffortModelId('swe-2-1-medium-lightning')).toEqual({
      base: 'swe-2-1',
      effort: 'medium',
      speed: '-lightning'
    })
    expect(parseDevinEffortModelId('kimi-k2-6')).toBeNull()

    expect(composeDevinLaunchModel('swe-2-1-medium', 'high')).toBe('swe-2-1-high')
    expect(composeDevinLaunchModel('swe-2-1', 'xhigh')).toBe('swe-2-1-xhigh')
    expect(composeDevinLaunchModel('swe-2-1-medium-lightning', 'high')).toBe(
      'swe-2-1-high-lightning'
    )
    expect(composeDevinLaunchModel('kimi-k2-6', undefined)).toBe('kimi-k2-6')

    const withEffort = resolveAgentSessionOptionLaunch(
      'devin',
      { model: 'swe-2-1-medium', effort: 'high' },
      ['--verbosity', '2'],
      false
    )
    expect(withEffort.args).toEqual(['--model', 'swe-2-1-high'])
    expect(withEffort.appliedValues).toEqual({ model: 'swe-2-1-medium', effort: 'high' })

    const withoutEffort = resolveAgentSessionOptionLaunch(
      'devin',
      { model: 'kimi-k2-6' },
      [],
      false
    )
    expect(withoutEffort.args).toEqual(['--model', 'kimi-k2-6'])
    expect(withoutEffort.appliedValues).toEqual({ model: 'kimi-k2-6' })
  })

  it('tracks Devin required-value CLI options across -- terminators', () => {
    const tokens = [
      '--config',
      '--',
      '--model',
      'swe-2-1-low',
      '--verbosity',
      '2',
      '--',
      '--model',
      'keep-in-prompt'
    ]
    expect(agentArgTerminatorIndex('devin', tokens)).toBe(6)
    expect(removeAgentArgOption('devin', tokens, ['--model'])).toEqual([
      '--config',
      '--',
      '--verbosity',
      '2',
      '--',
      '--model',
      'keep-in-prompt'
    ])
  })

  it('validates and merges Devin extra-agent-args across shells and produces a valid placeholder', () => {
    const placeholder = getExtraAgentArgsPlaceholder('devin')
    expect(placeholder).toBe('--model model-id')
    expect(parseExtraAgentArgs({ agent: 'devin', extraAgentArgs: placeholder }).ok).toBe(true)

    expect(
      parseExtraAgentArgs({
        agent: 'devin',
        extraAgentArgs: '--model=swe-2-1-high'
      })
    ).toEqual({
      ok: true,
      tokens: ['--model=swe-2-1-high'],
      kinds: new Set(['model'])
    })

    for (const forbidden of [
      '--effort high',
      '--permission-mode dangerous',
      '--cloud',
      '--config /tmp/devin.json'
    ]) {
      expect(parseExtraAgentArgs({ agent: 'devin', extraAgentArgs: forbidden }).ok, forbidden).toBe(
        false
      )
    }

    for (const shell of ['posix', 'powershell', 'cmd'] as const) {
      const merged = mergeExtraAgentArgs({
        agent: 'devin',
        defaultArgs: '--model swe-2-1-low --verbosity 2 -- "fix bug"',
        extraAgentArgs: '--model swe-2-1-high',
        shell
      })
      expect(merged.ok).toBe(true)
      if (merged.ok) {
        const parsed = tokenizeStartupCommand(merged.agentArgs, shell)
        expect(parsed).toMatchObject({
          ok: true,
          tokens: ['--verbosity', '2', '--model', 'swe-2-1-high', '--', 'fix bug']
        })
      }
    }
  })
})
