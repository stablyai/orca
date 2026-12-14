import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'
import { OPENCODE_LAUNCH_OPTION_CATALOG } from './agent-session-option-catalog-opencode'

const FLASH = 'opencode-go/deepseek-v4.1-flash'

describe('OPENCODE_LAUNCH_OPTION_CATALOG', () => {
  it('accepts worker-start --model with --effort max and composes the CLI variant', () => {
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'opencode',
        openCodeModelLaunchSupported: true,
        model: FLASH,
        effort: 'max'
      })
    ).toEqual({ preferences: { model: FLASH, effort: 'max' } })

    const resolved = resolveAgentSessionOptionLaunch(
      'opencode',
      { model: FLASH, effort: 'max' },
      [],
      false
    )
    expect(resolved.args).toEqual(['--model', `${FLASH}#max`])
    expect(resolved.appliedValues).toEqual({ model: FLASH, effort: 'max' })
  })

  it('keeps the model default when --effort is omitted', () => {
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'opencode',
        openCodeModelLaunchSupported: true,
        model: FLASH
      })
    ).toEqual({
      preferences: { model: FLASH }
    })

    const resolved = resolveAgentSessionOptionLaunch('opencode', { model: FLASH }, [], false)
    expect(resolved.args).toEqual(['--model', FLASH])
    expect(resolved.appliedValues).toEqual({ model: FLASH })

    const explicitDefault = resolveAgentSessionOptionLaunch(
      'opencode',
      { model: `${FLASH}#high`, effort: 'default' },
      [],
      false
    )
    expect(explicitDefault.args).toEqual(['--model', FLASH])
    expect(explicitDefault.appliedValues).toEqual({ model: `${FLASH}#high`, effort: 'default' })
  })

  it('rejects an effort outside the exposed menu', () => {
    const rejected = checkAgentLaunchModelPreferences({
      agent: 'opencode',
      openCodeModelLaunchSupported: true,
      model: FLASH,
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
  })

  it('rejects --effort without --model and agents without launch preferences', () => {
    expect(checkAgentLaunchModelPreferences({ agent: 'opencode', effort: 'max' })).toMatchObject({
      refusal: { code: 'invalid_argument' }
    })
    expect(
      checkAgentLaunchModelPreferences({ agent: 'aider', model: FLASH, effort: 'max' })
    ).toMatchObject({ refusal: { code: 'invalid_argument' } })
  })

  it('exposes the effort option for opaque model ids', () => {
    const effort = OPENCODE_LAUNCH_OPTION_CATALOG.unknownModelOptions?.find(
      (option) => option.id === 'effort'
    )
    expect(effort?.kind.type).toBe('select')
    expect(
      effort?.kind.type === 'select' ? effort.kind.choices.map((choice) => choice.value) : []
    ).toEqual(['low', 'high', 'max', 'default'])
  })
})
