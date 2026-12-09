// Compatibility E2E: current desktop paired to an older server without `layout.remoteClient.v1`
// or `layout.intents.v1`:
//   (a) the pinned released origin/main server (`ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE`), matched
//       against `layout-compat-baselines.json` (`new-desktop-on-old-server`) plus tab create,
//       close pane, and sleep/wake;
//   (b) the current server started with `ORCA_SERVER_LAYOUT_OWNER=window` (both Electron serve and
//       Node orcad), proving automatic fallback to the legacy mirror without losing actions.
import type { Page } from '@stablyai/playwright-test'
import { LAYOUT_INTENTS_RUNTIME_CAPABILITY } from '../../src/shared/workspace-layout/published-layout/layout-intents-capability'
import type { TerminalLayoutSnapshot } from '../../src/shared/workspace-layout/terminal-tab-types'
import { expect, test } from './helpers/orca-app'
import {
  cliClient,
  orcadNodeExecutable,
  startHeadlessOracleHost,
  type HeadlessHostKind
} from './helpers/headless-layout-oracle-hosts'
import {
  expectLayoutCompatBaseline,
  expectReconnectedPaneEcho,
  IdLabels,
  normalizeRepoDirTitle,
  paneTreeBaseline,
  readSessionTabs,
  readSettled,
  readTerminals,
  sessionTabsBaseline
} from './helpers/layout-compat-baseline'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  launchPackagedServeHost,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV
} from './helpers/packaged-old-orca'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { isFrameDrawn } from './helpers/paired-desktop-server-layout'
import { readPairedPaneContent } from './helpers/paired-host-terminal'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from './helpers/paired-server-new-path-probes'
import { focusActiveTerminalInput } from './helpers/terminal'
import { readTerminalAccessibilityText } from './helpers/terminal-accessibility-tree'
import { setPaneTitleFromTerminalMenu } from './helpers/terminal-restart-persistence'

const PANE = '.pane[data-leaf-id]:visible'
const TAB = '[data-testid="sortable-tab"]'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const SPLIT_RIGHT = process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+D'

const WINDOW_SERVERS: { kind: HeadlessHostKind; name: string }[] = [
  { kind: 'electron', name: 'electron-window-server' },
  { kind: 'orcad', name: 'orcad-window-server' }
]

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
        const record = async (step: string): Promise<void> => {
          const observed = await readSettled(async () => ({
            oldServer: sessionTabsBaseline(
              await readSessionTabs(host.client, `path:${testRepoPath}`),
              labels
            ),
            oldServerTerminals: await readTerminals(host.client, `path:${testRepoPath}`, labels),
            desktop: await readDesktop(page, labels)
          }))
          steps.push({ step, ...observed })
        }

        await page.evaluate(
          ({ id, envId }) => window.__store?.getState().setActiveWorktree(id, `runtime:${envId}`),
          { id: worktreeId, envId: desktop.environmentId }
        )
        await expect(page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
        expect(await isFrameDrawn(desktop, worktreeId)).not.toBe(true)
        await record('desktop shows the server workspace')

        const firstLeaf = (await drawnLeaves(page))[0]!
        await page.locator(`${PANE} .xterm`).first().click()
        await page.keyboard.press(SPLIT_RIGHT)
        await expect(page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })
        await record('desktop splits right')

        await dragDivider(page)
        await record('desktop drags the divider')

        await setPaneTitleFromTerminalMenu(page, 'renamed-pane')
        await record('desktop renames a pane')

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
        await record('after the server restarts and the desktop reconnects')

        await expectLayoutCompatBaseline(
          testInfo,
          `new-desktop-on-old-server${LAYOUT_OWNER_SWITCH_ON ? '.layout-owner' : ''}`,
          {
            runtimeProtocolVersion: status?.runtimeProtocolVersion ?? null,
            steps
          }
        )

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

test.describe('layout compat: current desktop on current server with ORCA_SERVER_LAYOUT_OWNER=window', () => {
  for (const server of WINDOW_SERVERS) {
    test(`new-desktop-on-${server.name}: fallback mirror handles tab create, split, drag, rename, close, sleep/wake, and restart`, async ({
      testRepoPath
    }, testInfo) => {
      test.skip(server.kind === 'orcad' && !orcadNodeExecutable(), 'out/orcad is not built')
      test.setTimeout(360_000)
      const host = await startHeadlessOracleHost(server.kind, {
        extraEnv: { ORCA_SERVER_LAYOUT_OWNER: 'window' }
      })
      const client = cliClient(host)
      try {
        const hostStatus = await client.call<{ capabilities?: string[] }>('status.get')
        const hostCapabilities = hostStatus.result.capabilities ?? []
        expect(hostCapabilities).not.toContain(LAYOUT_INTENTS_RUNTIME_CAPABILITY)
        expect(hostCapabilities).not.toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

        await client.call('repo.add', { path: testRepoPath, kind: 'git' })
        await client.call('terminal.create', {
          worktree: `path:${testRepoPath}`,
          title: 'host-made'
        })

        const desktop = await launchPairedElectronClient(
          { pairingUrl: host.pairingUrl },
          testInfo,
          server.name
        )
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
              { timeout: 60_000, message: `Desktop never listed workspace from ${server.name}` }
            )
            .not.toBe('')

          await page.evaluate(
            ({ id, envId }) => {
              const state = window.__store!.getState()
              state.setActiveView('terminal')
              state.setActiveWorktree(id, `runtime:${envId}`)
            },
            { id: worktreeId, envId: desktop.environmentId }
          )
          await expect(page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
          expect(await isFrameDrawn(desktop, worktreeId)).not.toBe(true)

          const firstLeaf = (await drawnLeaves(page))[0]!
          await page.locator(`${PANE} .xterm`).first().click()
          await page.keyboard.press(SPLIT_RIGHT)
          await expect(page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })

          await dragDivider(page)
          await setPaneTitleFromTerminalMenu(page, 'renamed-pane')

          await expect
            .poll(
              async () => {
                const listed = await readSessionTabs(client, `path:${testRepoPath}`)
                return listed.tabs.some(
                  (tab) =>
                    tab.type === 'terminal' &&
                    Object.values(tab.parentLayout?.titlesByLeafId ?? {}).includes('renamed-pane')
                )
              },
              { timeout: 30_000, message: 'Pane rename never reached window-owned server' }
            )
            .toBe(true)

          await host.restart()
          await expectReconnectedPaneEcho({
            page,
            environmentId: desktop.environmentId,
            leafId: firstLeaf,
            host: client,
            worktree: `path:${testRepoPath}`,
            readDrawn: async () =>
              readTerminalAccessibilityText(
                page,
                (await page.evaluate(() => window.__store?.getState().activeTabId)) ?? ''
              )
          })

          const secondLeaf = (await drawnLeaves(page)).find((leaf) => leaf !== firstLeaf)!
          await closePane(page, secondLeaf, 1)
          await expect
            .poll(
              async () =>
                (await readTerminals(client, `path:${testRepoPath}`, new IdLabels())).length,
              {
                timeout: 30_000
              }
            )
            .toBe(1)

          await createTerminalTabOnDesktop(page, 2)
          await expect
            .poll(
              async () =>
                (await readSessionTabs(client, `path:${testRepoPath}`)).tabs.filter(
                  (tab) => tab.type === 'terminal'
                ).length,
              { timeout: 30_000 }
            )
            .toBe(2)

          await sleepFromSidebar(page, worktreeId)
          await expect
            .poll(
              async () =>
                (
                  await client.call<{ totalCount: number }>('terminal.list', {
                    worktree: `path:${testRepoPath}`,
                    requireFreshPtyLiveness: true
                  })
                ).result.totalCount,
              { timeout: 30_000 }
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
                  await client.call<{ totalCount: number }>('terminal.list', {
                    worktree: `path:${testRepoPath}`,
                    requireFreshPtyLiveness: true
                  })
                ).result.totalCount,
              {
                timeout: 30_000,
                message: `Slept pane on ${server.name} never spawned a woke PTY`
              }
            )
            .toBeGreaterThanOrEqual(1)
          const activeTabId = await page.evaluate(
            () => window.__store?.getState().activeTabId ?? ''
          )
          const sendWakeEcho = async (): Promise<void> => {
            await focusActiveTerminalInput(page)
            await page.keyboard.type("echo WINDOW_SERVER''_WOKE")
            await page.keyboard.press('Enter')
          }
          await sendWakeEcho()
          let wakeAttempts = 0
          await expect
            .poll(
              async () => {
                const content = await readPairedPaneContent(page, activeTabId)
                if (!content.includes('WINDOW_SERVER_WOKE')) {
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
                message: `Slept pane on ${server.name} never woke and answered input`
              }
            )
            .toContain('WINDOW_SERVER_WOKE')
        } finally {
          await desktop.dispose()
        }
      } finally {
        await host.dispose()
      }
    })
  }
})
