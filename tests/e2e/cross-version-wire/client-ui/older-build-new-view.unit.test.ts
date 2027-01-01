// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createWebUiApi } from '@/web/preload-api/preferences/web-ui-api'
import { ActiveViewPreference } from '../../../../src/main/persistence/preferences/active-view-preference'
import * as release from '../release-checkouts/release-checkout'

const callRuntimeResult = vi.hoisted(() => vi.fn())
vi.mock('@/web/runtime/client/web-runtime-calls', () => ({ callRuntimeResult }))
vi.mock('@/web/runtime/client/web-runtime-session', async (original) => ({
  ...(await original<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))

let OlderPreference: new (
  dataFile: string,
  legacyActiveView: unknown
) => Pick<ActiveViewPreference, 'get' | 'set' | 'flushOrThrow'>
let olderUiUpdate: { parse: (value: unknown) => unknown }
let olderHydratedView: (value: unknown, webClient: boolean) => string

beforeAll(async () => {
  // The last stable release before the Bot board view.
  const checkout = await release.materializeReleaseCheckout('v1.4.327')
  const [preference, params, sanitizers] = await Promise.all([
    release.importReleaseCheckoutModule(
      checkout,
      'src/main/persistence/preferences/active-view-preference.ts'
    ),
    release.importReleaseCheckoutModule(
      checkout,
      'src/shared/rpc-contract/client-ui/client-ui-params.ts'
    ),
    release.importReleaseCheckoutModule(
      checkout,
      'src/renderer/src/store/slices/ui/ui-slice-hydration-sanitizers.ts'
    )
  ])
  OlderPreference = release.releaseModuleExport(preference, 'ActiveViewPreference')
  olderUiUpdate = release.releaseModuleExport(params, 'UiUpdate')
  olderHydratedView = release.releaseModuleExport(sanitizers, 'sanitizeHydratedActiveView')
}, 180_000)

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('opens a profile left on the Bot board in an older build, which can still save its own view', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-older-build-view-'))
  directories.push(directory)
  const dataFile = join(directory, 'orca-data.json')
  const current = new ActiveViewPreference(dataFile, 'tasks')
  current.set('botBoard')
  current.flushOrThrow()
  expect(readFileSync(join(directory, 'active-view.json'), 'utf8')).toBe(
    '{"activeView":"botBoard"}\n'
  )

  expect(new OlderPreference(dataFile, undefined).get()).toBe('terminal')
  const older = new OlderPreference(dataFile, 'tasks')
  expect(older.get()).toBe('tasks')
  older.set('settings')
  older.flushOrThrow()
  expect(new ActiveViewPreference(dataFile, 'tasks').get()).toBe('settings')
})

it('leaves an older paired computer on its own view and keeps the rest of the write', async () => {
  await createWebUiApi().set({ activeView: 'botBoard', sidebarWidth: 280 })
  const [, wire] = callRuntimeResult.mock.calls.find(([method]) => method === 'ui.set')!
  expect(olderUiUpdate.parse(JSON.parse(JSON.stringify(wire)))).toStrictEqual({ sidebarWidth: 280 })
  expect(olderHydratedView('botBoard', true)).toBe('terminal')
  expect(olderHydratedView('botBoard', false)).toBe('terminal')
})

it('carries on when a host from before value tolerance refuses the write', async () => {
  callRuntimeResult.mockRejectedValueOnce(new Error('Invalid params'))
  await expect(createWebUiApi().set({ activeView: 'botBoard' })).resolves.toBeUndefined()
  expect(callRuntimeResult).toHaveBeenLastCalledWith('ui.set', { activeView: 'botBoard' }, 15_000)
})
