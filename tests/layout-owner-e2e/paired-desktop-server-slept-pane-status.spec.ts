/**
 * C5-L312 follow-up: a slept server terminal's pane shows as sleeping on the desktop right away. The
 * desktop waits as starting for a bound pane with no handle (typed keys are held for it); a slept pane
 * has none either, so the server must say sleeping or the pane waits out the bounded handle wait.
 * Sleep goes over the local socket: a new WebSocket would mark dead panes sleeping on its own.
 *
 * Then, with the switch on and off: showing a slept server pane and typing into it wakes its terminal,
 * and the keys typed during the wake reach the woken terminal once, in order.
 *
 * A pane slept by another client while the desktop shows another workspace stops counting as a live
 * terminal there, so the workspace dims and Hide sleeping drops its row; waking the pane brings it back.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

/** Sleeps the workspace over the server's local socket, as another client does. */
async function sleepOnServer(host: HeadlessPairedRuntimeHost, worktreeId: string): Promise<void> {
  // A terminal this new can still be reading its liveness; the sleep is asked again until it answers.
  await expect(async () => {
    await host.client.call('terminal.sleep', { worktree: `id:${worktreeId}` })
  }).toPass({ timeout: 30_000 })
}

/** The desktop's live terminals for the workspace: what its sleeping read counts. */
function liveTerminalCount(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate((id) => {
    const state = window.__store!.getState()
    return (state.tabsByWorktree[id] ?? []).reduce(
      (count, tab) => count + (state.ptyIdsByTabId[tab.id]?.length ?? 0),
      0
    )
  }, worktreeId)
}

/** The server's live terminals for the workspace; null while it cannot yet read their liveness. */
async function serverTerminalCount(
  host: HeadlessPairedRuntimeHost,
  worktreeId: string
): Promise<number | null> {
  try {
    const listed = await host.client.call<{ totalCount: number }>('terminal.list', {
      worktree: `id:${worktreeId}`,
      requireFreshPtyLiveness: true
    })
    return listed.result.totalCount
  } catch (error) {
    if (String(error).includes('terminal_liveness_unavailable')) {
      return null
    }
    throw error
  }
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

  test('slept by another client, its workspace reads asleep until the pane wakes', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(300_000)
    const host = await launchHeadlessPairedRuntimeHost()
    const client = await launchPairedElectronClient(host.offer, testInfo, 'slept-pane-sidebar')
    const { page } = client
    const awayDir = mkdtempSync(path.join(os.tmpdir(), 'orca-slept-pane-away-'))
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const slept = await createServerTerminal(host, worktreeId)
      await showServerTab(page, client.environmentId, worktreeId, slept.webTabId)
      const other = await createServerTerminal(host, worktreeId)
      await showServerTab(page, client.environmentId, worktreeId, other.webTabId)
      // A shown slept pane keeps its binding (it would wake on reconnect), so the desktop looks elsewhere.
      const away = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: awayDir,
        kind: 'folder'
      })
      const awayId = await waitForWorktree(host, away.result.repo.id)
      const awayTab = await createServerTerminal(host, awayId)
      await showServerTab(page, client.environmentId, awayId, awayTab.webTabId)
      // The new-style card draws the sleeping dim; a folder workspace is the default-branch row,
      // which Hide sleeping keeps unless told otherwise.
      await page.evaluate(async () => {
        const state = window.__store!.getState()
        state.setAlwaysShowDefaultBranchWorkspace(false)
        await state.updateSettings({ experimentalNewWorktreeCardStyle: true })
      })
      const row = page.locator(`[data-worktree-sidebar] [data-worktree-id="${worktreeId}"]`)
      await expect.poll(() => liveTerminalCount(page, worktreeId), { timeout: 30_000 }).toBe(2)
      await expect(row).toHaveCount(1)
      await expect(row.locator('[data-worktree-sleeping-dim]')).toHaveCount(0)

      await sleepOnServer(host, worktreeId)
      await expect
        .poll(() => serverTerminalCount(host, worktreeId), {
          timeout: 30_000,
          message: 'the server terminal never slept'
        })
        .toBe(0)
      await expect
        .poll(() => paneStart(page, slept.webTabId, slept.leafId), { timeout: 30_000 })
        .toBe('sleeping')
      await expect
        .poll(() => liveTerminalCount(page, worktreeId), {
          timeout: 30_000,
          message: 'the desktop still counts the slept terminals as live'
        })
        .toBe(0)
      await expect(row.locator('[data-worktree-sleeping-dim]')).toHaveCount(1, {
        timeout: 30_000
      })
      await page.evaluate(() => window.__store!.getState().setShowSleepingWorkspaces(false))
      await expect(row, 'Hide sleeping kept the slept workspace').toHaveCount(0, {
        timeout: 30_000
      })

      await showServerTab(page, client.environmentId, worktreeId, slept.webTabId)
      await focusActiveTerminalInput(page)
      await page.keyboard.type("echo WOKE''_ROW")
      await page.keyboard.press('Enter')
      await expect
        .poll(() => readPairedPaneContent(page, slept.webTabId), {
          timeout: 60_000,
          message: 'the slept pane never answered typed input'
        })
        .toContain('WOKE_ROW')
      expect(await paneStart(page, slept.webTabId, slept.leafId)).not.toBe('sleeping')
      await expect
        .poll(async () => (await serverTerminalCount(host, worktreeId)) ?? 0)
        .toBeGreaterThan(0)
      await expect.poll(() => liveTerminalCount(page, worktreeId)).toBeGreaterThan(0)
      await expect(row, 'the woken workspace never came back').toHaveCount(1, { timeout: 30_000 })
      await expect(row.locator('[data-worktree-sleeping-dim]')).toHaveCount(0)
    } finally {
      await client.dispose()
      await host.dispose()
      rmSync(awayDir, { recursive: true, force: true })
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

// Why both settings here: the wake is not gated, and this spec's CI job runs with the switch on.
const SWITCH_SETTINGS = [
  ['on', 'main'],
  ['off', 'off']
] as const

for (const [switchName, owner] of SWITCH_SETTINGS) {
  for (const sleptBy of ['the desktop sidebar', 'another client'] as const) {
    test(`switch ${switchName}: a server terminal slept by ${sleptBy} wakes when its pane is shown, and answers typed input`, async ({
      testRepoPath
    }, testInfo) => {
      test.setTimeout(300_000)
      const extraEnv = { ORCA_LAYOUT_OWNER: owner, ORCA_SERVER_LAYOUT_OWNER: owner }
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
        if (sleptBy === 'the desktop sidebar') {
          await sleepFromSidebar(client.page, worktreeId)
        } else {
          // Another client sleeps a pane this desktop is not looking at.
          const other = await createServerTerminal(host, worktreeId)
          await showServerTab(client.page, client.environmentId, worktreeId, other.webTabId)
          await sleepOnServer(host, worktreeId)
        }
        await expect
          .poll(() => serverTerminalCount(host, worktreeId), {
            timeout: 30_000,
            message: 'the server terminal never slept'
          })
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
}
