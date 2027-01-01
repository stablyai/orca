// Compatibility E2E: current desktop paired to the pinned released origin/main server
// (`ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE`) without `layout.remoteClient.v1` or
// `layout.intents.v1`, matched against `layout-compat-baselines.json`
// (`new-desktop-on-old-server`) plus tab create, close pane, and sleep/wake.
import type { Page } from '@stablyai/playwright-test'
import { LAYOUT_INTENTS_RUNTIME_CAPABILITY } from '../../src/shared/workspace-layout/published-layout/layout-intents-capability'
import type { TerminalLayoutSnapshot } from '../../src/shared/workspace-layout/terminal-tab-types'
import { expect, test } from './electron-app/orca-app'
import {
  expectLayoutCompatBaseline,
  expectReconnectedPaneEcho,
  IdLabels,
  normalizeRepoDirTitle,
  paneTreeBaseline,
  readSessionTabs,
  readTerminals,
  readUntil,
  sessionTabsBaseline
} from './layout-checks/layout-compat-baseline'
import {
  launchPackagedServeHost,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV
} from './released-orca/packaged-old-orca'
import { launchPairedElectronClient } from './paired-clients/paired-electron-client'
import { isFrameDrawn } from './paired-clients/paired-desktop-server-layout'
import { readPairedPaneContent } from './paired-clients/paired-host-terminal'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from './paired-clients/paired-server-new-path-probes'
import { focusActiveTerminalInput } from './terminals/terminal'
import { readTerminalAccessibilityText } from '../e2e/terminal/input/terminal-accessibility-tree'
import { setPaneTitleFromHeader } from './terminals/terminal-restart-persistence'

const PANE = '.pane[data-leaf-id]:visible'
const TAB = '[data-testid="sortable-tab"]'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const SPLIT_RIGHT = process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+D'

/** The shown tab's pane tree and titles as the desktop holds them, and the panes it draws. */
async function readDesktop(page: Page, labels: IdLabels) {
  const held = await page.evaluate(() => {
    const state = window.__store?.getState()
    const tabId = state?.activeTabId ?? null
    const layout: TerminalLayoutSnapshot | null = tabId
      ? (state?.terminalLayoutsByTabId[tabId] ?? null)
      : null
    return {
      tabCount: document.querySelectorAll('[data-testid="sortable-tab"]').length,
      drawnPaneTitles: [...document.querySelectorAll<HTMLElement>('.pane-title-text')]
        .filter((title) => title.offsetParent !== null)
        .map((title) => title.textContent?.trim() ?? ''),
      root: layout?.root ?? null,
      titlesByLeafId: layout?.titlesByLeafId ?? {}
    }
  })
  const drawn = await page
    .locator(PANE)
    .evaluateAll((panes) => panes.map((pane) => pane.dataset.leafId ?? ''))
  return {
    tabs: held.tabCount,
    tree: paneTreeBaseline(held.root, labels),
    paneTitles: Object.entries(held.titlesByLeafId)
      .map(([leafId, title]) => `${labels.label('leaf', leafId)}=${title}`)
      .sort(),
    drawnPanes: drawn.map((leafId) => labels.label('leaf', leafId)),
    drawnPaneTitles: held.drawnPaneTitles.map(normalizeRepoDirTitle)
  }
}

/** A pointer drag of the first vertical divider, 200 px to the right. */
async function dragDivider(page: Page): Promise<void> {
  const divider = page.locator('.pane-divider.is-vertical:visible').first()
  const box = (await divider.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 200, y, { steps: 20 })
  await page.mouse.up()
}

async function drawnLeaves(page: Page): Promise<string[]> {
  return page.locator(PANE).evaluateAll((panes) => panes.map((pane) => pane.dataset.leafId ?? ''))
}

async function closePane(page: Page, leafId: string, expectedRemaining: number): Promise<void> {
  await page.locator(`${PANE}[data-leaf-id="${leafId}"] .xterm`).click()
  await page.keyboard.press(`${MOD}+w`)
  const confirm = page.getByRole('button', { name: 'Stop and Close' })
  await expect
    .poll(
      async () => {
        if (await confirm.isVisible().catch(() => false)) {
          await confirm.click()
        }
        return page.locator(PANE).count()
      },
      { timeout: 30_000, message: `Closing pane ${leafId} never reached ${expectedRemaining}` }
    )
    .toBe(expectedRemaining)
}

async function createTerminalTabOnDesktop(page: Page, expectedTabs: number): Promise<void> {
  await page.getByRole('button', { name: 'New tab' }).click({ force: true })
  await page
    .getByRole('button', { name: /New Terminal/i })
    .first()
    .click()
  await expect(page.locator(TAB)).toHaveCount(expectedTabs, { timeout: 30_000 })
}

async function sleepFromSidebar(page: Page, worktreeId: string): Promise<void> {
  const row = page.locator(`[data-worktree-sidebar] [data-worktree-id="${worktreeId}"]`).first()
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Sleep', exact: true }).click()
}

test.describe('layout compat: current desktop on a released origin/main server', () => {
  test.skip(packagedExecutableMissing, `${PACKAGED_EXECUTABLE_ENV} must point at a released Orca`)

  test('new-desktop-on-old-server: baseline split/drag/rename/restart plus tab create, close pane, and sleep/wake', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)
    const host = await launchPackagedServeHost(packagedExecutable!)
    try {
      await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
      await host.client.call('terminal.create', {
        worktree: `path:${testRepoPath}`,
        title: 'host-made'
      })
      const desktop = await launchPairedElectronClient(host.offer, testInfo, 'released-server')
      try {
        const page = desktop.page
        let worktreeId = ''
        await expect
          .poll(
            async () =>
              (worktreeId = await page.evaluate(
                (repo) =>
                  window.__store
                    ?.getState()
                    .allWorktrees()
                    .find((worktree) => worktree.path === repo)?.id ?? '',
                testRepoPath
              )),
            { timeout: 60_000, message: 'Desktop never listed the released server workspace' }
          )
          .not.toBe('')

        const status = await page.evaluate(async (environmentId) => {
          const response = await window.api.runtimeEnvironments.getStatus({
            selector: environmentId,
            timeoutMs: 30_000
          })
          return response.ok ? response.result : null
        }, desktop.environmentId)
        const capabilities = status?.capabilities ?? []
        expect(capabilities).not.toContain(LAYOUT_INTENTS_RUNTIME_CAPABILITY)
        expect(capabilities).not.toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

        const labels = new IdLabels()
        const steps: unknown[] = []
        const readObserved = async () => ({
          oldServer: sessionTabsBaseline(
            await readSessionTabs(host.client, `path:${testRepoPath}`),
            labels
          ),
          oldServerTerminals: await readTerminals(host.client, `path:${testRepoPath}`, labels),
          desktop: await readDesktop(page, labels)
        })
        type Observed = Awaited<ReturnType<typeof readObserved>>
        const record = async (
          step: string,
          ready?: (value: Observed) => boolean
        ): Promise<void> => {
          const observed = ready ? await readUntil(readObserved, ready) : await readObserved()
          steps.push({ step, ...observed })
        }

        await page.evaluate(
          ({ id, envId }) => window.__store?.getState().setActiveWorktree(id, `runtime:${envId}`),
          { id: worktreeId, envId: desktop.environmentId }
        )
        await expect(page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
        expect(await isFrameDrawn(desktop, worktreeId)).not.toBe(true)
        await record(
          'desktop shows the server workspace',
          (value) =>
            value.oldServer.rows.length > 0 &&
            value.oldServerTerminals.length > 0 &&
            value.desktop.tabs > 0 &&
            value.desktop.drawnPanes.length > 0
        )

        const firstLeaf = (await drawnLeaves(page))[0]!
        await page.locator(`${PANE} .xterm`).first().click()
        await page.keyboard.press(SPLIT_RIGHT)
        await expect(page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })
        await record(
          'desktop splits right',
          (value) =>
            value.oldServer.rows.length >= 2 &&
            value.oldServer.rows.every(
              (row) => row.type !== 'terminal' || (row.pty !== null && typeof row.tree === 'object')
            ) &&
            value.oldServerTerminals.length >= 2 &&
            value.desktop.drawnPanes.length >= 2 &&
            typeof value.desktop.tree === 'object'
        )

        await dragDivider(page)
        await record(
          'desktop drags the divider',
          (value) =>
            typeof value.desktop.tree === 'object' &&
            value.desktop.tree !== null &&
            value.desktop.tree.ratio !== 0.5 &&
            value.oldServer.rows.some(
              (row) =>
                row.type === 'terminal' &&
                JSON.stringify(row.tree) === JSON.stringify(value.desktop.tree)
            )
        )

        await setPaneTitleFromHeader(page, 'renamed-pane')
        await record(
          'desktop renames a pane',
          (value) =>
            value.desktop.paneTitles.some((title) => title.endsWith('=renamed-pane')) &&
            value.oldServer.rows.some(
              (row) =>
                row.type === 'terminal' &&
                (row.paneTitles ?? []).some((title) => title.endsWith('=renamed-pane'))
            )
        )

        await host.restart()
        await expectReconnectedPaneEcho({
          page,
          environmentId: desktop.environmentId,
          leafId: firstLeaf,
          host: host.client,
          worktree: `path:${testRepoPath}`,
          readDrawn: async () =>
            readTerminalAccessibilityText(
              page,
              (await page.evaluate(() => window.__store?.getState().activeTabId)) ?? ''
            )
        })
        await record(
          'after the server restarts and the desktop reconnects',
          (value) =>
            value.oldServer.rows.length >= 2 &&
            value.oldServerTerminals.length >= 2 &&
            value.desktop.drawnPanes.length >= 2
        )

        await expectLayoutCompatBaseline(testInfo, 'new-desktop-on-old-server.layout-owner', {
          runtimeProtocolVersion: status?.runtimeProtocolVersion ?? null,
          steps
        })

        // Additional old-server flows: close pane, create tab, and sleep/wake.
        const secondLeaf = (await drawnLeaves(page)).find((leaf) => leaf !== firstLeaf)!
        await closePane(page, secondLeaf, 1)
        await expect
          .poll(
            async () =>
              (await readTerminals(host.client, `path:${testRepoPath}`, new IdLabels())).length,
            {
              timeout: 30_000,
              message: 'Old server never dropped the closed split pane'
            }
          )
          .toBe(1)

        await createTerminalTabOnDesktop(page, 2)
        await expect
          .poll(
            async () =>
              (await readSessionTabs(host.client, `path:${testRepoPath}`)).tabs.filter(
                (tab) => tab.type === 'terminal'
              ).length,
            { timeout: 30_000, message: 'Old server never listed the desktop-created tab' }
          )
          .toBe(2)

        await sleepFromSidebar(page, worktreeId)
        await expect
          .poll(
            async () =>
              (
                await host.client.call<{ totalCount: number }>('terminal.list', {
                  worktree: `path:${testRepoPath}`,
                  requireFreshPtyLiveness: true
                })
              ).result.totalCount,
            { timeout: 30_000, message: 'Old server terminals never slept' }
          )
          .toBe(0)

        await page.evaluate(
          ({ id, envId }) => {
            const state = window.__store!.getState()
            state.setActiveView('terminal')
            state.setActiveWorktree(id, `runtime:${envId}`)
          },
          { id: worktreeId, envId: desktop.environmentId }
        )
        await expect(page.locator(PANE)).toHaveCount(1, { timeout: 30_000 })
        await expect
          .poll(
            async () =>
              (
                await host.client.call<{ totalCount: number }>('terminal.list', {
                  worktree: `path:${testRepoPath}`,
                  requireFreshPtyLiveness: true
                })
              ).result.totalCount,
            { timeout: 30_000, message: 'Slept pane on released server never spawned a woke PTY' }
          )
          .toBeGreaterThanOrEqual(1)
        const activeTabId = await page.evaluate(() => window.__store?.getState().activeTabId ?? '')
        const sendWakeEcho = async (): Promise<void> => {
          await focusActiveTerminalInput(page)
          await page.keyboard.type("echo OLD_RELEASE''_WOKE")
          await page.keyboard.press('Enter')
        }
        await sendWakeEcho()
        let wakeAttempts = 0
        await expect
          .poll(
            async () => {
              const content = await readPairedPaneContent(page, activeTabId)
              if (!content.includes('OLD_RELEASE_WOKE')) {
                wakeAttempts += 1
                if (wakeAttempts % 4 === 0) {
                  await sendWakeEcho().catch(() => undefined)
                }
              }
              return content
            },
            {
              timeout: 60_000,
              intervals: [1_000],
              message: 'Slept pane on released server never woke and answered input'
            }
          )
          .toContain('OLD_RELEASE_WOKE')
      } finally {
        await desktop.dispose()
      }
    } finally {
      await host.dispose()
    }
  })
})
