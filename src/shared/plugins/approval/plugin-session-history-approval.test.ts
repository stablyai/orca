import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../manifest/plugin-manifest'
import { fingerprintPluginConsent } from './plugin-consent-fingerprint'
import { pluginUpdateAccessGrowth } from './plugin-update-access-growth'

it('requires fresh approval when another existing command gains the selected session', () => {
  const manifest = (includeExport: boolean) =>
    pluginManifestSchema.parse({
      manifestVersion: 2,
      execution: 'trusted-worker',
      id: 'notes',
      name: 'Notes',
      version: '1.0.0',
      engines: { orca: '>=1.4.321' },
      main: 'worker.mjs',
      capabilities: [{ kind: 'history:selection' }],
      contributes: {
        commands: [
          { id: 'save', title: 'Save', sessionHistory: true },
          { id: 'export', title: 'Export', ...(includeExport ? { sessionHistory: true } : {}) }
        ]
      }
    })

  const before = manifest(false)
  const after = manifest(true)
  expect(pluginUpdateAccessGrowth(before, after).contributions).toEqual(['commands'])
  expect(pluginUpdateAccessGrowth(after, before).contributions).toEqual([])
  expect(fingerprintPluginConsent(before, 'dev-folder:notes')).not.toBe(
    fingerprintPluginConsent(after, 'dev-folder:notes')
  )
})
