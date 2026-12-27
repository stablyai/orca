import { describe, expect, it } from 'vitest'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'
import {
  sourceControlActionAgentPicksModel,
  sourceControlActionOptions
} from '../../../source-control/ai/recipes/source-control-action-options'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import { structuredLaunchSeedOptions } from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import {
  applyStructuredAgentSessionModelCatalog,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '../view/structured-agent-session-option-view'

describe('DROID_LAUNCH_OPTION_CATALOG', () => {
  it('exposes Droid launch catalog and Settings > Agents model and reasoning effort pickers', () => {
    const catalog = getAgentSessionOptionLaunchCatalog('droid')
    expect(catalog).not.toBeNull()
    expect(catalog?.supportsWorkerLaunchPreferences).toBe(true)
    expect(sourceControlActionAgentPicksModel('droid')).toBe(true)

    const options = sourceControlActionOptions('droid', '')
    expect(options.map((row) => row.option.id)).toEqual(['effort'])

    expect(
      checkAgentLaunchModelPreferences({
        agent: 'droid',
        model: 'claude-sonnet-5-6',
        effort: 'medium'
      })
    ).toEqual({ preferences: { model: 'claude-sonnet-5-6', effort: 'medium' } })

    const rejected = checkAgentLaunchModelPreferences({
      agent: 'droid',
      model: 'claude-sonnet-5-6',
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
  })

  it('emits Droid CLI model and reasoning effort flags without colliding with -r resume', () => {
    const resolved = resolveAgentSessionOptionLaunch(
      'droid',
      { model: 'claude-sonnet-5-6', effort: 'medium' },
      ['-r', 'session-123'],
      false
    )
    expect(resolved.args).toEqual(['--model', 'claude-sonnet-5-6', '--reasoning-effort', 'medium'])
    expect(resolved.appliedValues).toEqual({ model: 'claude-sonnet-5-6', effort: 'medium' })
  })

  it('prefers explicit agentLaunchChoices.droid over catalog defaults and falls back to catalog default when unset', () => {
    const seedCatalog = structuredAgentSessionSeedCatalog('droid')
    const catalogState = applyStructuredAgentSessionModelCatalog(
      createStructuredAgentSessionOptionState('droid', seedCatalog),
      seedCatalog,
      {
        origin: 'live-session',
        fetchedAt: 1,
        listingNamesConfiguredModel: true,
        models: [
          {
            id: 'claude-sonnet-5-6',
            label: 'Claude Sonnet 5.6',
            isDefault: true,
            defaultEffort: 'medium',
            declaredDefaultEffort: 'medium',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' }
            ]
          },
          {
            id: 'claude-opus-5-6',
            label: 'Claude Opus 5.6',
            isDefault: false,
            efforts: [
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' }
            ]
          }
        ]
      },
      { newLaunch: true }
    )

    const unsetSeed = structuredLaunchSeedOptions({ agentLaunchChoices: {} }, 'droid')
    const defaultSnapshot = structuredAgentSessionShownSnapshot(
      structuredAgentSessionOptionView(catalogState, unsetSeed, {})
    )
    expect(defaultSnapshot.find((entry) => entry.id === 'model')?.kind.currentValue).toBe(
      'claude-sonnet-5-6'
    )
    expect(defaultSnapshot.find((entry) => entry.id === 'effort')?.kind.currentValue).toBe('medium')

    const explicitSeed = structuredLaunchSeedOptions(
      {
        agentLaunchChoices: {
          droid: { model: 'claude-opus-5-6', options: { effort: 'high' } }
        }
      },
      'droid'
    )
    expect(explicitSeed).toEqual({
      model: 'claude-opus-5-6',
      effort: 'high',
      permissionMode: 'ask'
    })
    const explicitSnapshot = structuredAgentSessionShownSnapshot(
      structuredAgentSessionOptionView(catalogState, explicitSeed, {})
    )
    expect(explicitSnapshot.find((entry) => entry.id === 'model')?.kind.currentValue).toBe(
      'claude-opus-5-6'
    )
    expect(explicitSnapshot.find((entry) => entry.id === 'effort')?.kind.currentValue).toBe('high')
  })
})
