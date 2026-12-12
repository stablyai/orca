// End-to-end journey: current desktop paired to the pinned released server
// (`ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE`, without `layout.remoteClient.v1` or `layout.intents.v1`).
// Covers connect, list workspaces, open terminals and type, reorder/split/close panes and tabs,
// editor and browser tabs, sleep/wake, server restart and reconnect, and desktop restart and restore.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalRead
} from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import { LAYOUT_INTENTS_RUNTIME_CAPABILITY } from '../../src/shared/workspace-layout/published-layout/layout-intents-capability'
import { toHostSessionTabId } from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { expectReconnectedPaneEcho, readSessionTabs } from './helpers/layout-compat-baseline'
import {
  launchPackagedServeHost,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV
} from './helpers/packaged-old-orca'
import { isFrameDrawn } from './helpers/paired-desktop-server-layout'
import { waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { readPairedPaneContent } from './helpers/paired-host-terminal'
import {
  flushDesktopSession,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from './helpers/paired-server-new-path-probes'
import { focusActiveTerminalInput } from './helpers/terminal'

const PANE = '.pane[data-leaf-id]:visible'
const TAB = '[data-testid="sortable-tab"]'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const SPLIT_RIGHT = process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+D'

type TabEntry = { readonly id: string; readonly kind: string; readonly entityId: string }

async function drawnLeaves(page: Page): Promise<string[]> {
  return page.locator(PANE).evaluateAll((panes) => panes.map((pane) => pane.dataset.leafId ?? ''))
}

async function readDesktopTabs(page: Page, worktreeId: string): Promise<TabEntry[]> {
  return page.evaluate((ws) => {
    const state = window.__store!.getState()
    const tabsById = new Map((state.unifiedTabsByWorktree[ws] ?? []).map((tab) => [tab.id, tab]))
    const ordered: TabEntry[] = []
    for (const group of state.groupsByWorktree[ws] ?? []) {
      for (const tabId of group.tabOrder) {
        const tab = tabsById.get(tabId)
        if (tab) {
          ordered.push({ id: tab.id, kind: tab.contentType, entityId: tab.entityId })
        }
      }
    }
    return ordered
  }, worktreeId)
}

async function readDomTabIds(page: Page): Promise<string[]> {
  return page.locator(TAB).evaluateAll((tabs) => tabs.map((tab) => tab.dataset.tabId ?? ''))
}

async function listLiveTerminals(
  host: Awaited<ReturnType<typeof launchPackagedServeHost>>,
  worktree: string,
  requireFreshPtyLiveness = false
) {
  const response = await host.client.call<RuntimeTerminalListResult>('terminal.list', {
    worktree,
    ...(requireFreshPtyLiveness ? { requireFreshPtyLiveness: true } : {})
  })
  return response.result.terminals
}

async function createTerminalTabOnDesktop(page: Page, expectedTabs: number): Promise<void> {
  await page.getByRole('button', { name: 'New tab' }).click({ force: true })
  await page
    .getByRole('button', { name: /New Terminal/i })
    .first()
    .click()
  await expect(page.locator(TAB)).toHaveCount(expectedTabs, { timeout: 30_000 })
}

async function typeAndVerifyEcho(args: {
  page: Page
  host: Awaited<ReturnType<typeof launchPackagedServeHost>>
  worktree: string
  tabId: string
  leafId: string
  markerExpr: string
  expectedMarker: string
}): Promise<void> {
  const sendCommand = async (): Promise<void> => {
    const paneXterm = args.page.locator(`${PANE}[data-leaf-id="${args.leafId}"] .xterm`)
    await expect(paneXterm).toBeVisible({ timeout: 30_000 })
    await paneXterm.click()
    await args.page.keyboard.type(`echo ${args.markerExpr}`)
    await args.page.keyboard.press('Enter')
  }
  await sendCommand()

  let attempts = 0
  await expect
    .poll(
      async () => {
        const terminals = await listLiveTerminals(args.host, args.worktree)
        const handle = terminals.find((terminal) => terminal.leafId === args.leafId)?.handle
        if (!handle) {
          attempts += 1
          if (attempts % 4 === 0) {
            await sendCommand().catch(() => undefined)
          }
          return ''
        }
        const read = await args.host.client.call<{ terminal: RuntimeTerminalRead }>(
          'terminal.read',
          { terminal: handle, limit: 200 }
        )
        const output = read.result.terminal.tail.join('\n')
        if (!output.includes(args.expectedMarker)) {
          attempts += 1
          if (attempts % 4 === 0) {
            await sendCommand().catch(() => undefined)
          }
        }
        return output
      },
      {
        timeout: 45_000,
        intervals: [1_000],
        message: `Host terminal for leaf ${args.leafId} never echoed ${args.expectedMarker}`
      }
    )
    .toContain(args.expectedMarker)

  await expect
    .poll(
      () =>
        args.page.evaluate(
          ({ tabId, leafId }) => {
            const pane = window.__paneManagers
              ?.get(tabId)
              ?.getPanes?.()
              .find((entry) => entry.container.dataset.leafId === leafId)
            return pane?.serializeAddon?.serialize?.() ?? ''
          },
          { tabId: args.tabId, leafId: args.leafId }
        ),
      {
        timeout: 30_000,
        message: `Desktop pane ${args.leafId} never rendered ${args.expectedMarker}`
      }
    )
    .toContain(args.expectedMarker)
}

async function dragTabBefore(page: Page, sourceTabId: string, targetTabId: string): Promise<void> {
  const source = page.locator(`${TAB}[data-tab-id="${sourceTabId}"]`).first()
  const target = page.locator(`${TAB}[data-tab-id="${targetTabId}"]`).first()
  await source.scrollIntoViewIfNeeded()
  await target.scrollIntoViewIfNeeded()
  const sourceBox = (await source.boundingBox())!
  const targetBox = (await target.boundingBox())!
  const startX = sourceBox.x + sourceBox.width / 2
  const startY = sourceBox.y + sourceBox.height / 2
  const destX = targetBox.x + targetBox.width * 0.2
  const destY = targetBox.y + targetBox.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + (destX < startX ? -12 : 12), startY, { steps: 4 })
  await page.waitForTimeout(150)
  await page.mouse.move(destX, destY, { steps: 12 })
  await page.waitForTimeout(150)
  await page.mouse.up()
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

async function closeTabById(page: Page, tabId: string, expectedRemaining: number): Promise<void> {
  const tab = page.locator(`${TAB}[data-tab-id="${tabId}"]`).first()
  await tab.click()
  await tab.getByRole('button', { name: /^Close tab /i }).click()
  const confirm = page.getByRole('button', { name: 'Stop and Close' })
  await expect
    .poll(
      async () => {
        if (await confirm.isVisible().catch(() => false)) {
          await confirm.click()
        }
        return page.locator(TAB).count()
      },
      { timeout: 30_000, message: `Closing tab ${tabId} never reached ${expectedRemaining}` }
    )
    .toBe(expectedRemaining)
}

async function sleepFromSidebar(page: Page, worktreeId: string): Promise<void> {
  const row = page.locator(`[data-worktree-sidebar] [data-worktree-id="${worktreeId}"]`).first()
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Sleep', exact: true }).click()
}

async function waitForWorkspacesListed(
  page: Page,
  expectedPaths: readonly string[]
): Promise<string[]> {
  let ids: string[] = []
  await expect
    .poll(
      async () => {
        ids = await page.evaluate((paths) => {
          const worktrees = window.__store?.getState().allWorktrees() ?? []
          return paths.map((repoPath) => worktrees.find((w) => w.path === repoPath)?.id ?? '')
        }, expectedPaths)
        return ids.every((id) => id.length > 0)
      },
      {
        timeout: 60_000,
        message: `Paired desktop never listed all released server workspaces: ${expectedPaths.join(', ')}`
      }
    )
    .toBe(true)
  return ids
}

test.describe('paired current desktop on released server: end-to-end journey', () => {
  test.skip(packagedExecutableMissing, `${PACKAGED_EXECUTABLE_ENV} must point at a released Orca`)

  test('connect, list workspaces, open/type terminals, reorder/split/close tabs, editor/browser tabs, sleep/wake, server restart, desktop restart', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)

    const editorFileName = 'released-server-note.md'
    const editorFilePath = path.join(testRepoPath, editorFileName)
    const editorBody = 'RELEASED_SERVER_FILE_BODY_OK'
    writeFileSync(editorFilePath, `# Released Server Note\n\n${editorBody}\n`)

    const secondWorkspacePath = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-released-ws2-'))
    writeFileSync(path.join(secondWorkspacePath, 'README.md'), '# Second Workspace\n')

    const host = await launchPackagedServeHost(packagedExecutable!)
    let desktop: PairedElectronClient | null = null
    const pageErrors: string[] = []
    const attachErrorTracker = (page: Page): void => {
      page.on('pageerror', (error) => {
        pageErrors.push(error.stack ?? error.message)
      })
    }

    try {
      // 1. Seed two workspaces on the released server and one host-created terminal.
      const repo1 = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'git'
      })
      const repo2 = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: secondWorkspacePath,
        kind: 'folder'
      })
      const hostWorktreeId1 = await waitForWorktree(host, repo1.result.repo.id)
      const hostWorktreeId2 = await waitForWorktree(host, repo2.result.repo.id)
      expect(hostWorktreeId1).not.toBe(hostWorktreeId2)

      const worktree1 = `id:${hostWorktreeId1}`
      await host.client.call('terminal.create', {
        worktree: worktree1,
        title: 'host-initial'
      })

      // 2. Connect the current desktop and confirm legacy released server capabilities.
      desktop = await launchPairedElectronClient(host.offer, testInfo, 'released-server-journey')
      attachErrorTracker(desktop.page)

      const status = await desktop.page.evaluate(async (environmentId) => {
        const response = await window.api.runtimeEnvironments.getStatus({
          selector: environmentId,
          timeoutMs: 30_000
        })
        return response.ok ? response.result : null
      }, desktop.environmentId)
      expect(status, 'Paired desktop could not read released server status').not.toBeNull()
      const capabilities = status?.capabilities ?? []
      expect(capabilities).not.toContain(LAYOUT_INTENTS_RUNTIME_CAPABILITY)
      expect(capabilities).not.toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)

      // 3. List both workspaces and switch between them.
      const [worktreeId1, worktreeId2] = await waitForWorkspacesListed(desktop.page, [
        testRepoPath,
        secondWorkspacePath
      ])
      expect(worktreeId1).toBe(hostWorktreeId1)
      expect(worktreeId2).toBe(hostWorktreeId2)

      await desktop.page.evaluate(
        ({ id, envId }) => window.__store?.getState().setActiveWorktree(id, `runtime:${envId}`),
        { id: worktreeId2, envId: desktop.environmentId }
      )
      await desktop.page.evaluate(
        ({ id, envId }) => window.__store?.getState().setActiveWorktree(id, `runtime:${envId}`),
        { id: worktreeId1, envId: desktop.environmentId }
      )
      await expect(desktop.page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
      expect(await isFrameDrawn(desktop, worktreeId1)).not.toBe(true)

      // 4. Type into the host-created terminal, then open two more terminal tabs and type into one.
      const tabA = (await readDomTabIds(desktop.page))[0]!
      const leafA = (await drawnLeaves(desktop.page))[0]!
      await typeAndVerifyEcho({
        page: desktop.page,
        host,
        worktree: worktree1,
        tabId: tabA,
        leafId: leafA,
        markerExpr: 'RELEASED_T1_$((20+1))',
        expectedMarker: 'RELEASED_T1_21'
      })

      await createTerminalTabOnDesktop(desktop.page, 2)
      const tabB = (await readDomTabIds(desktop.page)).find((id) => id !== tabA)!
      const leafB = (await drawnLeaves(desktop.page))[0]!
      await typeAndVerifyEcho({
        page: desktop.page,
        host,
        worktree: worktree1,
        tabId: tabB,
        leafId: leafB,
        markerExpr: 'RELEASED_T2_$((20+2))',
        expectedMarker: 'RELEASED_T2_22'
      })

      await createTerminalTabOnDesktop(desktop.page, 3)
      const tabC = (await readDomTabIds(desktop.page)).find((id) => id !== tabA && id !== tabB)!
      const leafC = (await drawnLeaves(desktop.page))[0]!
      expect([tabA, tabB, tabC].every(Boolean)).toBe(true)
      expect([leafA, leafB, leafC].every(Boolean)).toBe(true)

      await expect
        .poll(
          async () =>
            (await readSessionTabs(host.client, worktree1)).tabs.filter(
              (tab) => tab.type === 'terminal'
            ).length,
          { timeout: 30_000, message: 'Released server never mirrored all 3 terminal tabs' }
        )
        .toBe(3)

      // 5. Reorder tabs (drag tabC before tabA) and confirm both desktop and server keep the order.
      const expectedOrderAfterDrag = [tabC, tabA, tabB]
      const expectedLeafOrderAfterDrag = [leafC, leafA, leafB]
      await dragTabBefore(desktop.page, tabC, tabA)
      await expect
        .poll(() => readDomTabIds(desktop!.page), {
          timeout: 30_000,
          message: 'Desktop tab bar did not apply tab reorder'
        })
        .toEqual(expectedOrderAfterDrag)

      await expect
        .poll(
          async () => {
            const listed = await readSessionTabs(host.client, worktree1)
            const order = listed.tabGroups?.[0]?.tabOrder ?? []
            return order.map((parentTabId) => {
              const found = listed.tabs.find(
                (tab) => tab.type === 'terminal' && tab.parentTabId === parentTabId
              )
              return found?.type === 'terminal' ? found.leafId : null
            })
          },
          { timeout: 30_000, message: 'Released server never persisted the reordered tab order' }
        )
        .toEqual(expectedLeafOrderAfterDrag)
      // Confirm no snap-back on subsequent snapshots.
      await desktop.page.waitForTimeout(1_500)
      expect(await readDomTabIds(desktop.page)).toEqual(expectedOrderAfterDrag)

      // 6. Split tabA, type into the new split pane, then close the split pane and close tabB.
      await desktop.page.locator(`${TAB}[data-tab-id="${tabA}"]`).click()
      await expect(desktop.page.locator(PANE)).toHaveCount(1, { timeout: 30_000 })
      await desktop.page.locator(`${PANE}[data-leaf-id="${leafA}"] .xterm`).click()
      await desktop.page.keyboard.press(SPLIT_RIGHT)
      await expect(desktop.page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })
      const splitLeaf = (await drawnLeaves(desktop.page)).find((leaf) => leaf !== leafA)!
      await typeAndVerifyEcho({
        page: desktop.page,
        host,
        worktree: worktree1,
        tabId: tabA,
        leafId: splitLeaf,
        markerExpr: 'RELEASED_SPLIT_$((20+3))',
        expectedMarker: 'RELEASED_SPLIT_23'
      })

      await expect
        .poll(async () => (await listLiveTerminals(host, worktree1, true)).length, {
          timeout: 30_000,
          message: 'Released server did not report all 4 live terminals after split'
        })
        .toBe(4)

      await closePane(desktop.page, splitLeaf, 1)
      await expect
        .poll(async () => (await listLiveTerminals(host, worktree1, true)).length, {
          timeout: 30_000,
          message: 'Released server never dropped the closed split pane'
        })
        .toBe(3)

      await closeTabById(desktop.page, tabB, 2)
      await expect
        .poll(async () => (await listLiveTerminals(host, worktree1, true)).length, {
          timeout: 30_000,
          message: 'Released server never dropped the closed terminal tab'
        })
        .toBe(2)
      await expect
        .poll(() => readDomTabIds(desktop!.page), {
          timeout: 30_000,
          message: 'Remaining terminal tabs did not keep their reordered positions after tab close'
        })
        .toEqual([tabC, tabA])

      // 7. Open an editor tab (reading the file from the released server).
      const openedEditor = await desktop.page.evaluate(
        ({ filePath, fileName, worktreeId, environmentId }) => {
          const state = window.__store!.getState()
          const fileId = state.openFile({
            filePath,
            relativePath: fileName,
            worktreeId,
            runtimeEnvironmentId: environmentId,
            language: 'markdown',
            mode: 'edit'
          })
          const editorTabId =
            (window.__store!.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
              (tab) => tab.entityId === fileId
            )?.id ?? null
          return { fileId, editorTabId }
        },
        {
          filePath: editorFilePath,
          fileName: editorFileName,
          worktreeId: worktreeId1,
          environmentId: desktop.environmentId
        }
      )
      expect(openedEditor.editorTabId).not.toBeNull()
      await expect(desktop.page.getByText(editorBody)).toBeVisible({
        timeout: 30_000
      })

      await expect
        .poll(() => readDesktopTabs(desktop!.page, worktreeId1), {
          timeout: 30_000,
          message: 'Desktop did not hold both terminal tabs plus editor tab'
        })
        .toEqual(
          expect.arrayContaining([
            { id: tabC, kind: 'terminal', entityId: tabC },
            { id: tabA, kind: 'terminal', entityId: tabA },
            { id: openedEditor.editorTabId!, kind: 'editor', entityId: openedEditor.fileId }
          ])
        )

      // 8. Sleep the workspace from the sidebar, wake it, and prove input works with no lost terminal/editor tabs.
      await desktop.page.locator(`${TAB}[data-tab-id="${tabA}"]`).click()
      await expect(desktop.page.locator(PANE)).toHaveCount(1, { timeout: 30_000 })

      await sleepFromSidebar(desktop.page, worktreeId1)
      await expect
        .poll(async () => (await listLiveTerminals(host, worktree1, true)).length, {
          timeout: 30_000,
          message: 'Released server terminals never slept'
        })
        .toBe(0)

      await desktop.page.evaluate(
        ({ id, envId }) => {
          const state = window.__store!.getState()
          state.setActiveView('terminal')
          state.setActiveWorktree(id, `runtime:${envId}`)
        },
        { id: worktreeId1, envId: desktop.environmentId }
      )
      await expect(desktop.page.locator(PANE)).toHaveCount(1, { timeout: 30_000 })
      await expect
        .poll(async () => (await listLiveTerminals(host, worktree1, true)).length, {
          timeout: 30_000,
          message: 'Slept pane on released server never woke a live PTY'
        })
        .toBeGreaterThanOrEqual(1)

      const wokeTabId = await desktop.page.evaluate(
        () => window.__store?.getState().activeTabId ?? ''
      )
      const sendWakeEcho = async (): Promise<void> => {
        await focusActiveTerminalInput(desktop!.page)
        await desktop!.page.keyboard.type('echo RELEASED_WOKE_$((20+4))')
        await desktop!.page.keyboard.press('Enter')
      }
      await sendWakeEcho()
      let wakeAttempts = 0
      await expect
        .poll(
          async () => {
            const content = await readPairedPaneContent(desktop!.page, wokeTabId)
            if (!content.includes('RELEASED_WOKE_24')) {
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
        .toContain('RELEASED_WOKE_24')

      // Workspace sleep intentionally shuts down browser tabs; terminal and editor tabs must survive.
      const tabsAfterWake = await readDesktopTabs(desktop.page, worktreeId1)
      expect(tabsAfterWake.map((tab) => tab.kind).sort()).toEqual([
        'editor',
        'terminal',
        'terminal'
      ])

      // Open a browser tab before server and desktop restarts so all tab kinds are verified across both restarts.
      const browserTabId = await desktop.page.evaluate((worktreeId) => {
        const browserTab = window.__store!.getState().createBrowserTab(worktreeId, 'about:blank', {
          browserRuntimeEnvironmentId: null,
          title: 'released-server-browser',
          activate: false
        })
        return browserTab.id
      }, worktreeId1)
      await expect
        .poll(() => readDesktopTabs(desktop!.page, worktreeId1), {
          timeout: 30_000,
          message: 'Desktop did not hold both terminal tabs plus editor and browser tabs'
        })
        .toEqual(
          expect.arrayContaining([
            { id: tabC, kind: 'terminal', entityId: tabC },
            { id: tabA, kind: 'terminal', entityId: tabA },
            { id: openedEditor.editorTabId!, kind: 'editor', entityId: openedEditor.fileId },
            expect.objectContaining({ kind: 'browser', entityId: browserTabId })
          ])
        )
      const openedExtraTabs = { ...openedEditor, browserTabId }

      // 9. Restart the released server and verify reconnect, surviving tabs, and live echo.
      const activeLeafBeforeServerRestart = (await drawnLeaves(desktop.page))[0]!
      const activeTabBeforeServerRestart = await desktop.page.evaluate(
        () => window.__store?.getState().activeTabId ?? ''
      )
      await host.restart()
      await expectReconnectedPaneEcho({
        page: desktop.page,
        environmentId: desktop.environmentId,
        leafId: activeLeafBeforeServerRestart,
        host: host.client,
        worktree: worktree1,
        readDrawn: () => readPairedPaneContent(desktop!.page, activeTabBeforeServerRestart)
      })

      const tabsBeforeDesktopRestart = await readDesktopTabs(desktop.page, worktreeId1)
      expect(tabsBeforeDesktopRestart.map((tab) => tab.kind).sort()).toEqual([
        'browser',
        'editor',
        'terminal',
        'terminal'
      ])
      const liveTerminalsBeforeDesktopRestart = (
        await listLiveTerminals(host, worktree1, true)
      ).map((terminal) => terminal.ptyId)
      expect(liveTerminalsBeforeDesktopRestart.length).toBeGreaterThanOrEqual(1)

      const hostTerminalOrderBeforeDesktopRestart =
        (await readSessionTabs(host.client, worktree1)).tabGroups?.[0]?.tabOrder?.filter(
          (parentTabId) => parentTabId.length > 0
        ) ?? []
      expect(hostTerminalOrderBeforeDesktopRestart).toHaveLength(2)

      // 10. Restart the current desktop while the released server stays up and verify full restore.
      await flushDesktopSession(desktop.page)
      const userDataDir = desktop.userDataDir
      await desktop.quitPreservingProfile()
      desktop = null

      // Server terminals must stay alive while desktop is offline.
      expect(
        (await listLiveTerminals(host, worktree1, true)).map((terminal) => terminal.ptyId)
      ).toEqual(liveTerminalsBeforeDesktopRestart)

      desktop = await launchPairedElectronClient(host.offer, testInfo, 'released-server-journey', {
        reuseUserDataDir: userDataDir
      })
      attachErrorTracker(desktop.page)

      const [restoredWorktreeId1, restoredWorktreeId2] = await waitForWorkspacesListed(
        desktop.page,
        [testRepoPath, secondWorkspacePath]
      )
      expect(restoredWorktreeId1).toBe(hostWorktreeId1)
      expect(restoredWorktreeId2).toBe(hostWorktreeId2)

      await desktop.page.evaluate(
        ({ id, envId }) => {
          const state = window.__store!.getState()
          state.setActiveView('terminal')
          state.setActiveWorktree(id, `runtime:${envId}`)
        },
        { id: worktreeId1, envId: desktop.environmentId }
      )
      await expect
        .poll(
          async () => {
            const tabs = await readDesktopTabs(desktop!.page, worktreeId1)
            return {
              kinds: tabs.map((tab) => tab.kind).sort(),
              terminalHostIds: tabs
                .filter((tab) => tab.kind === 'terminal')
                .map((tab) => toHostSessionTabId(tab.entityId)),
              hasEditor: tabs.some(
                (tab) => tab.kind === 'editor' && tab.entityId === openedExtraTabs.fileId
              ),
              hasBrowser: tabs.some(
                (tab) => tab.kind === 'browser' && tab.entityId === openedExtraTabs.browserTabId
              )
            }
          },
          {
            timeout: 60_000,
            message: 'Restarted desktop did not restore all tabs from the released server'
          }
        )
        .toEqual({
          kinds: ['browser', 'editor', 'terminal', 'terminal'],
          terminalHostIds: hostTerminalOrderBeforeDesktopRestart,
          hasEditor: true,
          hasBrowser: true
        })

      // Activate the previously active live terminal tab and prove input still reaches the same server PTY.
      const restoredActiveTerminalTabId = (await readDesktopTabs(desktop.page, worktreeId1)).find(
        (tab) =>
          tab.kind === 'terminal' &&
          toHostSessionTabId(tab.entityId) === toHostSessionTabId(activeTabBeforeServerRestart)
      )?.id
      expect(restoredActiveTerminalTabId).toBeDefined()
      await desktop.page.locator(`${TAB}[data-tab-id="${restoredActiveTerminalTabId}"]`).click()
      await expect(desktop.page.locator(PANE)).toHaveCount(1, { timeout: 30_000 })
      const restoredLeaf = (await drawnLeaves(desktop.page))[0]!
      await typeAndVerifyEcho({
        page: desktop.page,
        host,
        worktree: worktree1,
        tabId: restoredActiveTerminalTabId!,
        leafId: restoredLeaf,
        markerExpr: 'RELEASED_RESTORE_$((20+5))',
        expectedMarker: 'RELEASED_RESTORE_25'
      })

      expect(pageErrors, 'Paired desktop emitted uncaught page errors').toEqual([])
    } finally {
      await desktop?.dispose()
      await host.dispose()
      rmSync(secondWorkspacePath, { recursive: true, force: true })
    }
  })
})
