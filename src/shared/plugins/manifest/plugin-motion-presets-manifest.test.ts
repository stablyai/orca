import { describe, expect, it } from 'vitest'
import {
  parseHostPluginManifest,
  parsePluginManifest,
  pluginManifestSchema
} from './plugin-manifest'
import { pluginContributionSummary } from '../contributions/plugin-contribution-summary'
import { pluginNeedsCliApproval } from '../approval/plugin-cli-approval'
import { pluginExecutionProfile } from '../contributions/plugin-execution-profile'
import { pluginUpdateAccessGrowth } from '../approval/plugin-update-access-growth'
import { strictPluginArtifactErrors } from '../authoring/plugin-strict-artifact-checks'

const BASE_V2 = {
  manifestVersion: 2,
  execution: 'data',
  id: 'aurora-motion',
  publisher: 'samples',
  name: 'Aurora Motion',
  version: '1.0.0',
  engines: { orca: '>=1.4.292' },
  contributes: {
    motionPresets: [{ id: 'aurora', title: 'Aurora', path: 'motion/aurora.json' }]
  }
}

describe('contributes.motionPresets manifest contract', () => {
  it('parses strict manifests and lists the preset in the contribution summary', () => {
    const parsed = parsePluginManifest(BASE_V2)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(pluginExecutionProfile(parsed.manifest)).toBe('data')
    expect(pluginNeedsCliApproval(parsed.manifest)).toBe(false)
    expect(pluginContributionSummary(parsed.manifest)).toEqual([
      { kind: 'motionPresets', name: 'Aurora' }
    ])
  })

  it('requires engines.orca to cover the motionPresets field', () => {
    const raw = {
      ...BASE_V2,
      engines: { orca: '>=1.4.245' }
    }
    const strict = parsePluginManifest(raw)
    expect(strict.ok).toBe(false)
    if (!strict.ok) {
      expect(strict.error).toContain('1.4.292')
    }
    const host = parseHostPluginManifest(raw)
    expect(host.ok).toBe(true)
  })

  it('rejects duplicate ids and malformed lists without throwing', () => {
    const duplicate = parsePluginManifest({
      ...BASE_V2,
      contributes: {
        motionPresets: [
          { id: 'aurora', title: 'Aurora', path: 'motion/a.json' },
          { id: 'aurora', title: 'Aurora 2', path: 'motion/b.json' }
        ]
      }
    })
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) {
      expect(duplicate.error).toContain('duplicate motionPresets id: aurora')
    }

    for (const bad of [
      { ...BASE_V2, contributes: { motionPresets: 'not-a-list' } },
      {
        ...BASE_V2,
        contributes: {
          motionPresets: [{ id: 'aurora', title: 'Aurora' }]
        }
      },
      {
        ...BASE_V2,
        contributes: {
          motionPresets: [{ id: 'aurora', title: 'Aurora', path: 'motion/aurora.json', extra: 1 }]
        }
      }
    ]) {
      const host = parseHostPluginManifest(bad)
      expect(host.ok).toBe(false)
    }
  })

  it('does not treat a declarative motion preset update as new authority', () => {
    const installed = pluginManifestSchema.parse({
      ...BASE_V2,
      contributes: {}
    })
    const next = pluginManifestSchema.parse(BASE_V2)
    expect(pluginUpdateAccessGrowth(installed, next)).toEqual({
      capabilities: [],
      execution: null,
      contributions: []
    })
  })

  it('reports strict motion artifact problems with the contribution path', () => {
    const parsed = parsePluginManifest(BASE_V2)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    const errors = strictPluginArtifactErrors(parsed.manifest, (path) =>
      path === 'motion/aurora.json'
        ? JSON.stringify({
            schemaVersion: 1,
            presets: [
              {
                id: 'aurora',
                title: 'Aurora',
                targets: ['rightSidebar.activityBar'],
                events: { hover: { kind: 'glow', opacity: 0.2, future: true } }
              }
            ]
          })
        : null
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('contributes.motionPresets "aurora" (motion/aurora.json):')
  })
})
