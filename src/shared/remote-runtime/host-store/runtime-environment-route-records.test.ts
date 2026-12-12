import './environment-store-worker-test-fixture'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ZodError } from 'zod'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../pairing/pairing'
import { editDirectRoutes } from '../routes/edit-direct-routes'
import { routePreferences } from '../routes/route-preferences'
import { environmentRouteBinding } from './runtime-environment-route-binding'
import { runtimeEnvironmentRoutes } from './runtime-environment-store'
import { environmentRoutes } from './runtime-environment-route-records'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment,
  resolveEnvironment
} from './runtime-environment-store-operations'
import { getEnvironmentStorePath } from './runtime-environment-store-records'

it('binds both sides of a compatibility address change without duplicating credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-routes-'))
  try {
    const endpoint = 'wss://one.home:443'
    const env = addEnvironmentFromPairingCode(root, {
      name: 'Home',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint,
        publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
        deviceToken: 'private-device-token'
      }),
      now: 100
    })
    const binding = environmentRouteBinding(env)
    const added = editDirectRoutes(
      routePreferences(endpoint),
      endpoint,
      { kind: 'save', address: 'other.local' },
      null
    )
    const update = { expectedRevision: 0, prefs: added.prefs }
    expect(await runtimeEnvironmentRoutes(root, env.id, binding, update)).toEqual(added.prefs)
    expect(await runtimeEnvironmentRoutes(root, env.id, binding, update)).toBe('conflict')
    const registry = getEnvironmentStorePath(root)
    const before = readFileSync(registry)
    const removed = editDirectRoutes(added.prefs, endpoint, { kind: 'remove', id: 'paired' }, null)
    environmentRoutes(root, env.id, binding, {
      expectedRevision: 1,
      prefs: removed.prefs,
      replacement: removed.paired
    })
    const current = resolveEnvironment(root, env.id)
    expect(current).toMatchObject({
      id: env.id,
      preferredEndpointId: env.preferredEndpointId,
      pairingRevision: env.pairingRevision
    })
    expect(current.endpoints[0]?.endpoint).toBe(removed.paired)
    expect(environmentRoutes(root, env.id, environmentRouteBinding(current))).toEqual(removed.prefs)
    const path = join(root, 'orca-environment-routes.json')
    expect(readFileSync(path, 'utf8')).not.toContain('private-device-token')
    // Simulate a stop after the staged list, before publishing the new catalog.
    writeFileSync(registry, before)
    expect(
      environmentRoutes(root, env.id, environmentRouteBinding(resolveEnvironment(root, env.id)))
    ).toEqual(added.prefs)
    expect(
      environmentRoutes(root, env.id, environmentRouteBinding({ ...env, pairingRevision: 1234 }))
    ).toBeNull()
    removeEnvironment(root, env.id)
    expect(environmentRoutes(root, env.id, binding)).toBeNull()
    for (const [corrupt, expected] of [
      ['{"version":', SyntaxError],
      ['{"version":2,"entries":{}}', ZodError]
    ] as const) {
      writeFileSync(path, corrupt)
      expect(environmentRoutes(root, env.id, binding)).toBeNull()
      expect(() => environmentRoutes(root, env.id, binding, update)).toThrow(expected)
      expect(readFileSync(path, 'utf8')).toBe(corrupt)
    }
  } finally {
    await removeTempDirs([root])
  }
})
