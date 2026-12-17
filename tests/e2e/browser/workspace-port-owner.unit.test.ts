// @vitest-environment happy-dom
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import {
  selectWorkspace,
  type SelectWorkspaceOptions
} from '../../../src/main/window/ownership/workspace-selection'
import type { UiActivateWorktreePayload } from '../../../src/preload/api/window-ui/ui-activate-worktree-payload'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../src/shared/window-ownership/window-claims'
import {
  openRoutedWorkspacePort,
  openWorkspacePortInBrowser
} from '@/lib/workspace-ports/workspace-port-actions'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await original())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (original) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await original())
)
vi.mock('electron', () => ({ app: {} }))
vi.mock('../../../src/main/window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true
}))
vi.mock('../../../src/main/window/app-window-routing', () => ({ ownerOfTab: () => 'owner' }))
vi.mock('../../../src/main/window/activation/focus-existing-window', () => ({
  safelyRevealWindow: () => {}
}))
vi.mock('../../../src/main/window/app-window-registry', () => ({
  isAppWindowRendererCrashed: () => false,
  appWindowByKey: () => ({
    window: {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel: string, payload: UiActivateWorktreePayload) => deliveries.push(payload)
      }
    }
  })
}))

const deliveries: UiActivateWorktreePayload[] = []

it('opens the resolved loopback address only in the owning folder without seeding a shell', async () => {
  const worktreeId = 'folder:site'
  const url = 'http://site.localhost:4012/'
  const ownership = {
    windowKey: 'sender',
    select: async (ref: WindowWorkspaceRef, options: SelectWorkspaceOptions) => ({
      ok: await selectWorkspace(workspaceIdentityOf(ref.hostId, ref.workspaceKey), options)
    })
  }
  vi.stubGlobal('api', { ownership, localhostWorktreeLabels: { register: async () => ({ url }) } })
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: { [workspaceIdentityOf('local', worktreeId)]: 'owner' }
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(useAppStore.getInitialState(), true)
  })
  useAppStore.setState({
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    folderWorkspaces: [makeFolderWorkspace({ id: 'site', executionHostId: 'local' })]
  })
  const drawn = await drawTabsFromMain(useAppStore)
  onTestFinished(drawn.close)
  const { createBrowserTab, setRemoteBrowserPageHandle } = useAppStore.getState()
  const result = await openWorkspacePortInBrowser({
    port: {
      kind: 'workspace',
      id: 'tcp:3000',
      bindHost: '0.0.0.0',
      connectHost: 'localhost',
      port: 3000,
      protocol: 'http',
      owner: { worktreeId, repoId: 'site', displayName: 'Site', path: '/site', confidence: 'cwd' }
    },
    runtimeTarget: { kind: 'local' },
    localhostLabelRoute: {
      targetUrl: 'http://localhost:3000',
      projectName: 'Web',
      worktreeName: 'Site'
    },
    createBrowserTab,
    setRemoteBrowserPageHandle
  })
  expect(result.ok).toBe(true)
  expect(useAppStore.getState().browserTabsByWorktree[worktreeId] ?? []).toHaveLength(0)
  expect(deliveries).toHaveLength(1)
  ownership.windowKey = 'owner'
  expect(await openRoutedWorkspacePort(deliveries[0])).toBe(true)
  await drawn.settle()
  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe(worktreeId)
  expect(state.tabsByWorktree[worktreeId] ?? []).toHaveLength(0)
  expect(state.browserTabsByWorktree[worktreeId]).toHaveLength(1)
  const tabId = state.activeBrowserTabIdByWorktree[worktreeId]
  assert(tabId)
  expect(state.browserPagesByWorkspace[tabId]).toMatchObject([{ url }])

  layoutApplyTestTransport.answerWith({ refuse: 'window_not_owned' })
  expect(await openRoutedWorkspacePort(deliveries[0])).toBe(false)
  expect(useAppStore.getState().browserTabsByWorktree[worktreeId]).toHaveLength(1)
})
