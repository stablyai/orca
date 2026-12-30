// @vitest-environment happy-dom
import { beforeAll, expect, it, vi } from 'vitest'
import { createWebUiApi } from '@/web/preload-api/preferences/web-ui-api'
import { UiUpdate } from '../../../../src/shared/rpc-contract/client-ui/client-ui-params'
import type { TaskResumeState as State } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import * as release from '../release-checkouts/release-checkout'

const callRuntimeResult = vi.hoisted(() => vi.fn())
vi.mock('@/web/runtime/client/web-runtime-calls', () => ({ callRuntimeResult }))
vi.mock('@/web/runtime/client/web-runtime-session', async (original) => ({
  ...(await original<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))
let older: Pick<typeof UiUpdate, 'parse'>
beforeAll(async () => {
  const checkout = await release.materializeReleaseCheckout('v1.4.327')
  expect(checkout.commit).toBe('34283ef696c52425cdcc9b72a966585890ca8aef')
  const path = 'src/shared/rpc-contract/client-ui/client-ui-params.ts'
  const module = await release.importReleaseCheckoutModule(checkout, path)
  older = release.releaseModuleExport(module, 'UiUpdate')
}, 180_000)

it('preserves shared task preferences across paired web writes and nested additions', async () => {
  const taskResumeState = {
    githubMode: 'items',
    githubItemsPreset: 'review',
    githubItemsQuery: 'open',
    githubProjectHiddenFieldIdsByView: { v1: ['date'] },
    linearMode: 'views',
    linearPreset: 'assigned',
    linearQuery: 'release',
    linearContext: { kind: 'view', id: 'v1', workspaceId: 'w1', model: 'issue' },
    jiraPreset: 'all',
    jiraQuery: 'bug'
  } satisfies Required<State> & { linearContext: Required<NonNullable<State['linearContext']>> }
  await createWebUiApi().set({ sidebarOpen: false, sidebarWidth: 280, taskResumeState })
  const writes = callRuntimeResult.mock.calls.filter(([method]) => method === 'ui.set')
  expect(writes).toHaveLength(1)
  const wire = JSON.parse(JSON.stringify(writes[0][1]))
  const expected = {
    githubMode: 'items',
    githubItemsPreset: 'review',
    githubItemsQuery: 'open',
    githubProjectHiddenFieldIdsByView: { v1: ['date'] },
    linearMode: 'views',
    linearPreset: 'assigned',
    linearQuery: 'release',
    linearContext: { kind: 'view', id: 'v1', workspaceId: 'w1', model: 'issue' },
    jiraPreset: 'all',
    jiraQuery: 'bug'
  }
  expect(wire).toStrictEqual({ sidebarWidth: 280, taskResumeState: expected })
  expect(older.parse(wire)).toStrictEqual(wire)
  expect(UiUpdate.parse(wire)).toStrictEqual(wire)
  const future = structuredClone(wire)
  future.taskResumeState.futureLayout = 'grid'
  future.taskResumeState.linearContext.futureSort = 'date'
  expect(older.parse(future)).toStrictEqual({ sidebarWidth: 280 })
  expect(UiUpdate.parse(future)).toStrictEqual(wire)
})
