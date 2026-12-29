import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../installation/plugin-host-version'
import {
  PLUGIN_USAGE_PROVIDERS_SINCE,
  pluginUsageProviderPatchSchema
} from './plugin-usage-provider-contribution'
import { pluginUsageProviderToRateLimits } from '../../agent-usage/rate-limits/plugin-usage-provider-rate-limits'
import { pluginNeedsResidentWorker } from '../../../main/plugins/workers/worker-admission/plugin-resident-worker'

describe('contributes.usageProviders manifest and schema', () => {
  const baseManifest = (overrides?: Record<string, unknown>) => ({
    manifestVersion: 2,
    execution: 'trusted-worker',
    id: 'demo-usage',
    publisher: 'samples',
    name: 'Demo Usage',
    version: '1.0.0',
    engines: { orca: `>=${PLUGIN_USAGE_PROVIDERS_SINCE}` },
    pluginApi: 1,
    main: 'worker.ts',
    contributes: {
      commands: [{ id: 'refresh', title: 'Refresh' }],
      usageProviders: [
        {
          id: 'opendesign',
          name: 'OpenDesign',
          icon: 'gauge',
          refreshCommand: 'refresh'
        }
      ]
    },
    ...overrides
  })

  it('accepts a valid usageProviders contribution and starts a resident worker', () => {
    expect(
      satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_USAGE_PROVIDERS_SINCE}`)
    ).toBe(true)
    const parsed = parsePluginManifest(baseManifest())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.manifest.contributes.usageProviders).toEqual([
      {
        id: 'opendesign',
        name: 'OpenDesign',
        icon: 'gauge',
        refreshCommand: 'refresh'
      }
    ])
    expect(pluginNeedsResidentWorker(parsed.manifest)).toBe(true)
  })

  it('enforces the engine floor, trusted-worker profile, main entry, unique ids, and known refreshCommand', () => {
    expect(parsePluginManifest(baseManifest({ engines: { orca: '>=1.4.300' } }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/usageProviders.*1\.4\.334/)
    })
    expect(
      parsePluginManifest(baseManifest({ execution: 'declarative', main: undefined }))
    ).toMatchObject({ ok: false })
    expect(
      parsePluginManifest(
        baseManifest({
          contributes: {
            commands: [{ id: 'refresh', title: 'Refresh' }],
            usageProviders: [
              { id: 'od', name: 'OpenDesign' },
              { id: 'od', name: 'Duplicate' }
            ]
          }
        })
      )
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/duplicate usageProviders id: od/)
    })
    expect(
      parsePluginManifest(
        baseManifest({
          contributes: {
            commands: [],
            usageProviders: [{ id: 'od', name: 'OpenDesign', refreshCommand: 'missing' }]
          }
        })
      )
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unknown contributed command: missing/)
    })
  })

  it('validates usageProvider.update patch bounds and converts 5h/7d, 0%, countdown and error states', () => {
    const now = 1_765_000_000_000
    const resets5h = now + 2 * 60_000
    const resets7d = now + (86_400 + 15 * 3_600 + 55 * 60) * 1000

    expect(
      pluginUsageProviderPatchSchema.safeParse({
        status: 'ok',
        windows: [{ label: '5h', usedPercent: 101 }]
      }).success
    ).toBe(false)

    const okPatch = pluginUsageProviderPatchSchema.parse({
      status: 'ok',
      planType: 'Coding Plan',
      windows: [
        { label: '5h', usedPercent: 0, windowMinutes: 300, resetsAt: resets5h },
        { label: '7d', usedPercent: 100, windowMinutes: 10_080, resetsAt: resets7d }
      ],
      updatedAt: now
    })

    const rateLimits = pluginUsageProviderToRateLimits({
      pluginKey: 'local.opendesign-usage',
      pluginName: 'OpenDesign Usage',
      declared: { id: 'opendesign', name: 'OpenDesign', icon: 'gauge', refreshCommand: 'refresh' },
      patch: okPatch
    })

    expect(rateLimits).toMatchObject({
      provider: 'plugin:local.opendesign-usage/opendesign',
      status: 'ok',
      planType: 'Coding Plan',
      session: { usedPercent: 0, windowMinutes: 300, resetsAt: resets5h },
      weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: resets7d },
      updatedAt: now,
      error: null,
      pluginProvider: {
        pluginKey: 'local.opendesign-usage',
        pluginName: 'OpenDesign Usage',
        providerId: 'opendesign',
        displayName: 'OpenDesign',
        icon: 'gauge',
        refreshCommandId: 'refresh'
      }
    })

    expect(
      pluginUsageProviderToRateLimits({
        pluginKey: 'local.opendesign-usage',
        pluginName: 'OpenDesign Usage',
        declared: { id: 'opendesign', name: 'OpenDesign' },
        patch: { visible: false }
      })
    ).toBeNull()
  })
})
