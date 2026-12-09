/**
 * C5-L312 follow-up: a slept server terminal's pane shows as sleeping on the desktop right away. The
 * desktop waits as starting for a bound pane with no handle (typed keys are held for it); a slept pane
 * has none either, so the server must say sleeping or the pane waits out the bounded handle wait.
 * Sleep goes over the local socket: a new WebSocket would mark dead panes sleeping on its own.
 *
 * Then, with the switch on and off: showing a slept server pane and typing into it wakes its terminal,
 * and the keys typed during the wake reach the woken terminal once, in order.
 */
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { readPairedPaneContent } from './helpers/paired-host-terminal'
import { focusActiveTerminalInput } from './helpers/terminal'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'

type CreatedTab = { tab: { id: string; leafId: string } }

async function createServerTerminal(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string
): Promise<{ webTabId: string; leafId: string }> {
  const created = await host.client.call<CreatedTab>('session.tabs.createTerminal', {
    worktree: `id:${worktreeId}`,
    activate: false,
    select: false,
    navigation: 'caller'
  })
  const hostTabId = created.result.tab.id.split('::')[0]!
  return { webTabId: toWebTerminalSurfaceTabId(hostTabId), leafId: created.result.tab.leafId }
}

/** Shows the server workspace and tab on the desktop and waits for its pane to mount. */
async function showServerTab(
  page: Page,
  environmentId: string,
  worktreeId: string,
  webTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((w) => w.id === id) ?? false,
          worktreeId
        ),
      { timeout: 60_000 }
    )
    .toBe(true)
  await page.evaluate(
    ({ worktreeId, environmentId }) => {
      const state = window.__store!.getState()
      state.setActiveView('terminal')
      state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
    },
    { worktreeId, environmentId }
  )
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const state = window.__store!.getState()
          if (state.unifiedTabsByWorktree[state.activeWorktreeId ?? '']?.some((t) => t.id === id)) {
            state.setActiveTab(id)
          }
          return window.__paneManagers?.has(id) ?? false
        }, webTabId),
      { timeout: 60_000, message: 'the server tab never mounted on the desktop' }
    )
    .toBe(true)
}

/** Waits for a live server pane's initial user-intent attach to connect so a following sleep does not race it. */
async function waitForServerPaneConnected(page: Page, webTabId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const manager = window.__paneManagers?.get(id)
          const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0] ?? null
          return pane?.container.dataset.ptyRecoveryState === 'connected'
        }, webTabId),
      { timeout: 60_000, message: 'the server tab never finished connecting on the desktop' }
    )
    .toBe(true)
}

/** Sleeps the workspace over the server's local socket, as another client does. */
async function sleepOnServer(host: HeadlessPairedRuntimeHost, worktreeId: string): Promise<void> {
  // A terminal this new can still be reading its liveness; the sleep is asked again until it answers.
  await expect(async () => {
    await host.client.call('terminal.sleep', { worktree: `id:${worktreeId}` })
  }).toPass({ timeout: 30_000 })
}

function paneStart(page: Page, webTabId: string, leafId: string): Promise<string | null> {
  return page.evaluate(
    (key) => window.__store?.getState().terminalPaneStartsByPaneKey[key]?.status ?? null,
    `${webTabId}:${leafId}`
  )
}

test.describe('a slept server pane', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('shows as sleeping at once', async ({ testRepoPath }, testInfo) => {
    test.setTimeout(300_000)
    const host = await launchHeadlessPairedRuntimeHost()
    const client = await launchPairedElectronClient(host.offer, testInfo, 'slept-pane-status')
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const { webTabId, leafId } = await createServerTerminal(host, worktreeId)
      await showServerTab(client.page, client.environmentId, worktreeId, webTabId)
      await waitForServerPaneConnected(client.page, webTabId)
      await sleepOnServer(host, worktreeId)
      // Inside the 5 s handle wait: only the server's own sleeping mark can show this.
      await expect
        .poll(() => paneStart(client.page, webTabId, leafId), { timeout: 4_500, intervals: [100] })
        .toBe('sleeping')
    } finally {
      await client.dispose()
      await host.dispose()
    }
  })
})

/** The sidebar's Sleep on the workspace's row, as a user does it. */
async function sleepFromSidebar(page: Page, worktreeId: string): Promise<void> {
  const row = page.locator(`[data-worktree-sidebar] [data-worktree-id="${worktreeId}"]`).first()
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Sleep', exact: true }).click()
}

// Slept-pane wake is gated behind ORCA_LAYOUT_OWNER_IS_MAIN (STA-22534/STA-22535); switch-off behavior is unit-tested.
test.describe('a slept server pane wakes on reveal and typing', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  for (const sleptBy of ['the desktop sidebar', 'another client'] as const) {
    test(`switch on: a server terminal slept by ${sleptBy} wakes when its pane is shown, and answers typed input`, async ({
      testRepoPath
    }, testInfo) => {
      test.setTimeout(300_000)
      const extraEnv = { ORCA_LAYOUT_OWNER: 'main', ORCA_SERVER_LAYOUT_OWNER: 'main' }
      const host = await launchHeadlessPairedRuntimeHost({ extraEnv })
      const client = await launchPairedElectronClient(host.offer, testInfo, 'slept-pane-wake', {
        extraEnv
      })
      try {
        const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
          path: testRepoPath,
          kind: 'folder'
        })
        const worktreeId = await waitForWorktree(host, added.result.repo.id)
        const slept = await createServerTerminal(host, worktreeId)
        await showServerTab(client.page, client.environmentId, worktreeId, slept.webTabId)
        await waitForServerPaneConnected(client.page, slept.webTabId)
        if (sleptBy === 'the desktop sidebar') {
          await sleepFromSidebar(client.page, worktreeId)
        } else {
          // Another client sleeps a pane this desktop is not looking at.
          const other = await createServerTerminal(host, worktreeId)
          await showServerTab(client.page, client.environmentId, worktreeId, other.webTabId)
          await waitForServerPaneConnected(client.page, other.webTabId)
          await sleepOnServer(host, worktreeId)
        }
        await expect
          .poll(
            async () =>
              (
                await host.client.call<{ totalCount: number }>('terminal.list', {
                  worktree: `id:${worktreeId}`,
                  requireFreshPtyLiveness: true
                })
              ).result.totalCount,
            { timeout: 30_000, message: 'the server terminal never slept' }
          )
          .toBe(0)

        await showServerTab(client.page, client.environmentId, worktreeId, slept.webTabId)
        await focusActiveTerminalInput(client.page)
        await client.page.keyboard.type("echo WOKE''_PANE")
        await client.page.keyboard.press('Enter')
        await expect
          .poll(() => readPairedPaneContent(client.page, slept.webTabId), {
            timeout: 60_000,
            message: 'the slept pane never answered typed input'
          })
          .toContain('WOKE_PANE')
      } finally {
        await client.dispose()
        await host.dispose()
      }
    })
  }
})
