import { expect, it } from 'vitest'
import { fingerprintPluginConsent } from '../approval/plugin-consent-fingerprint'
import { pluginUpdateAccessGrowth } from '../approval/plugin-update-access-growth'
import { pluginManifestSchema } from '../manifest/plugin-manifest'

const manifest = (capabilities: unknown[]) =>
  pluginManifestSchema.safeParse({
    manifestVersion: 2,
    id: 'notes',
    publisher: 'samples',
    name: 'Notes',
    version: '1.0.0',
    execution: 'trusted-worker',
    main: 'worker.js',
    engines: { orca: '>=1.4.296' },
    capabilities
  })

it('asks for consent again when an update grants the CLI another handler', () => {
  expect(manifest([{ kind: 'cli:request' }]).success).toBe(false)
  expect(manifest([{ kind: 'storage:own', handler: 'notes.list' }]).success).toBe(false)
  const installed = manifest([{ kind: 'cli:request', handler: 'notes.list' }]).data!
  const next = manifest([
    { kind: 'cli:request', handler: 'notes.list' },
    { kind: 'cli:request', handler: 'notes.delete' }
  ]).data!
  expect(fingerprintPluginConsent(next, 'c')).not.toBe(fingerprintPluginConsent(installed, 'c'))
  expect(pluginUpdateAccessGrowth(installed, next).capabilities).toEqual(['cli:request'])
  expect(pluginUpdateAccessGrowth(next, installed).capabilities).toEqual([])
})
