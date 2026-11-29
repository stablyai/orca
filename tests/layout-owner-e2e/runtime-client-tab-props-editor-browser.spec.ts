// A runtime client's (CLI, older paired desktop) color and pin of an editor or browser tab in a desktop workspace reach main's layout and the window's tab.
import { RuntimeClient } from '../../src/cli/runtime/client'
import { expect, test } from './helpers/orca-app'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'

test('a runtime client colors and pins an editor and a browser tab of a desktop workspace', async ({
  electronApp,
  orcaPage
}) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const worktree = `id:${worktreeId}`
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(orcaPage))
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const client = new RuntimeClient(userDataDir, 30_000)
  try {
    await phone.call('files.open', { worktree, relativePath: 'README.md' })
    await phone.call('browser.tabCreate', { worktree, url: 'about:blank' })
    const rows = async () =>
      (await phone.call<RuntimeMobileSessionTabsResult>('session.tabs.list', { worktree })).tabs
    let editorId = ''
    let browserId = ''
    let browserWorkspaceId = ''
    await expect
      .poll(
        async () => {
          const tabs = await rows()
          editorId = tabs.find((tab) => tab.type === 'markdown' || tab.type === 'file')?.id ?? ''
          const browser = tabs.find((tab) => tab.type === 'browser')
          browserId = browser?.id ?? ''
          browserWorkspaceId = browser?.type === 'browser' ? browser.browserWorkspaceId : ''
          return Boolean(editorId && browserId && browserWorkspaceId)
        },
        { timeout: 30_000 }
      )
      .toBe(true)
    await client.call('session.tabs.setTabProps', { worktree, tabId: editorId, color: '#ef4444' })
    await client.call('session.tabs.setTabProps', { worktree, tabId: editorId, isPinned: true })
    await client.call('session.tabs.setTabProps', {
      worktree,
      tabId: browserWorkspaceId,
      color: '#ef4444'
    })
    await client.call('session.tabs.setTabProps', { worktree, tabId: browserId, isPinned: true })
    await expect(
      client.call('session.tabs.setTabProps', { worktree, tabId: editorId, viewMode: 'chat' })
    ).rejects.toThrow('invalid_params')
    const windowTab = (tabId: string) =>
      orcaPage.evaluate(
        ([id, tab]) => {
          const found = (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).find(
            (entry: { id: string }) => entry.id === tab
          )
          return found ? { color: found.color ?? null, isPinned: found.isPinned === true } : null
        },
        [worktreeId, tabId]
      )
    for (const tabId of [editorId, browserId]) {
      await expect
        .poll(() => windowTab(tabId), { timeout: 30_000 })
        .toEqual({ color: '#ef4444', isPinned: true })
    }
    const listed = await rows()
    for (const tabId of [editorId, browserId]) {
      expect(listed.find((tab) => tab.id === tabId)).toMatchObject({
        color: '#ef4444',
        isPinned: true
      })
    }
  } finally {
    phone.dispose()
  }
})
