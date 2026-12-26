import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../manifest/plugin-manifest'
import { pluginApprovalGrants } from './plugin-cli-approval'

it('lists a link route the 64-item catalog summary would cut off', () => {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 2,
    execution: 'declarative',
    id: 'busy',
    publisher: 'acme',
    name: 'Busy',
    version: '1.0.0',
    engines: { orca: '>=1.4.324' },
    capabilities: [],
    contributes: {
      commands: Array.from({ length: 64 }, (_, index) => ({
        id: `command-${index}`,
        title: `Command ${index}`,
        action: 'view.tasks'
      })),
      linkRoutes: [{ hostname: 'docs.example.com', destination: 'orca-browser' }]
    }
  })

  expect(pluginApprovalGrants(manifest).contributions).toContainEqual({
    kind: 'linkRoutes',
    name: 'docs.example.com',
    detail: 'orca-browser'
  })
})
