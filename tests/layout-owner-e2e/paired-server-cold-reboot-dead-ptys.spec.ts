// M1 regression E2E: after a cold server reboot where PTYs did not survive (daemon killed),
// persisted terminal panes must not remain stuck in `status: 'starting'` on either old
// (released) or new (current) desktops. Every pane must become startable — clicking/typing
// starts a fresh terminal on the server and renders output with no endless spinner.
import type { Page } from '@stablyai/playwright-test'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalRead
} from '../../src/shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalCreate } from '../../src/shared/terminal/runtime/runtime-terminal-create-contract'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import {
  cliClient,
  startHeadlessOracleHost,
  type HeadlessOracleHost
} from './helpers/headless-layout-oracle-hosts'
import { readPublishedLayout } from './helpers/layout-compat-baseline'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  launchPackagedPairedClient,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV
} from './helpers/packaged-old-orca'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { openTab } from './helpers/paired-desktop-server-terminal-tab'

const PANE = '.pane[data-leaf-id]:visible'
const SPLIT_RIGHT = process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+D'

async function drawnLeaves(page: Page): Promise<string[]> {
  return page.locator(PANE).evaluateAll((panes) => panes.map((pane) => pane.dataset.leafId ?? ''))
}

async function listServerTerminals(
  host: HeadlessOracleHost,
  worktree: string,
  requireFreshPtyLiveness = false
) {
  const listed = await cliClient(host).call<RuntimeTerminalListResult>('terminal.list', {
    worktree,
    ...(requireFreshPtyLiveness ? { requireFreshPtyLiveness: true } : {})
  })
  return listed.result.terminals
}

async function waitForDesktopReconnected(page: Page, environmentId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          async (selector) =>
            (await window.api.runtimeEnvironments.getStatus({ selector, timeoutMs: 5_000 })).ok,
          environmentId
        ),
      { timeout: 60_000, message: 'Desktop never reconnected after cold server reboot' }
    )
    .toBe(true)
}

async function expectServerSnapshotNotStuckStarting(
  host: HeadlessOracleHost,
  worktreeId: string,
  expectedPaneCount: number
): Promise<void> {
  const layout = await readPublishedLayout(host.pairingUrl, worktreeId)
  expect(layout, 'Rebooted server published no layout snapshot').not.toBeNull()
  const panes = (layout?.tabs ?? []).flatMap((tab) => tab.terminal?.panes ?? [])
  expect(panes.length).toBeGreaterThanOrEqual(expectedPaneCount)
  const stuckStarting = panes.filter((pane) => pane.status === 'starting')
  expect(
    stuckStarting,
    `Rebooted server with dead PTYs published status:'starting' panes: ${JSON.stringify(stuckStarting)}`
  ).toEqual([])
}

async function startAndEchoPaneOnDesktop(args: {
  page: Page
  host: HeadlessOracleHost
  worktree: string
  leafId: string
  markerExpr: string
  expectedMarker: string
  readDrawn: () => Promise<string | null>
}): Promise<void> {
  const pane = args.page.locator(`.pane[data-leaf-id="${args.leafId}"]`)
  await expect(pane).toBeVisible({ timeout: 30_000 })

  // If the pane offers a Start/Restart/Reconnect action button, click it; otherwise focus xterm.
  const actionButton = pane.getByRole('button', { name: /^(Start|Restart|Reconnect)$/i }).first()
  if (await actionButton.isVisible().catch(() => false)) {
    await actionButton.click()
  }

  // Wait until no retrying recovery spinner blocks the pane, then click and send a shell command.
  await expect
    .poll(
      async () => {
        if (await actionButton.isVisible().catch(() => false)) {
          await actionButton.click().catch(() => undefined)
        }
        const xtermVisible = await pane
          .locator('.xterm')
          .isVisible()
          .catch(() => false)
        const hasRetrySpinner = await pane
          .locator('[role="status"] svg.animate-spin')
          .isVisible()
          .catch(() => false)
        return xtermVisible && !hasRetrySpinner
      },
      {
        timeout: 45_000,
        intervals: [500],
        message: `Pane ${args.leafId} stayed stuck on a spinner after cold server reboot`
      }
    )
    .toBe(true)

  // Click and type into the pane; retry input once if the first click/keystroke triggered a fresh spawn.
  const sendCommand = async (): Promise<void> => {
    await pane.locator('.xterm').click()
    await args.page.keyboard.type(`echo ${args.markerExpr}`)
    await args.page.keyboard.press('Enter')
  }
  await sendCommand()

  let attempts = 0
  try {
    await expect
      .poll(
        async () => {
          const terminals = await listServerTerminals(args.host, args.worktree, true)
          const match = terminals.find(
            (terminal) => terminal.leafId === args.leafId && Boolean(terminal.handle)
          )
          if (!match?.handle) {
            attempts += 1
            if (attempts % 4 === 0) {
              await sendCommand().catch(() => undefined)
            }
            return ''
          }
          const read = await cliClient(args.host).call<{ terminal: RuntimeTerminalRead }>(
            'terminal.read',
            { terminal: match.handle, limit: 200 }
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
          timeout: 60_000,
          intervals: [1_000],
          message: `Pane ${args.leafId} never started a fresh live PTY and echoed ${args.expectedMarker}`
        }
      )
      .toContain(args.expectedMarker)
  } catch (error) {
    const serverTerminals = await listServerTerminals(args.host, args.worktree, true).catch(
      () => []
    )
    const serverSummary = await Promise.all(
      serverTerminals.map(async (terminal) => {
        const tail = terminal.handle
          ? await cliClient(args.host)
              .call<{ terminal: RuntimeTerminalRead }>('terminal.read', {
                terminal: terminal.handle,
                limit: 20
              })
              .then((read) => read.result.terminal.tail.slice(-4))
              .catch(() => [])
          : []
        return { leafId: terminal.leafId, handle: terminal.handle, ptyId: terminal.ptyId, tail }
      })
    )
    const domDiag = await args.page
      .evaluate(() => {
        const active = document.activeElement
        return {
          activeElement: active
            ? {
                tag: active.tagName,
                className: active.className,
                closestLeafId: active.closest<HTMLElement>('.pane[data-leaf-id]')?.dataset.leafId
              }
            : null,
          panes: Array.from(document.querySelectorAll<HTMLElement>('.pane[data-leaf-id]')).map(
            (el) => ({
              leafId: el.dataset.leafId,
              ptyId: el.dataset.ptyId ?? null,
              visible: el.offsetParent !== null,
              buttons: Array.from(el.querySelectorAll('button')).map((b) =>
                (b.textContent ?? '').trim()
              ),
              statusText: Array.from(el.querySelectorAll('[role="status"]')).map((s) =>
                (s.textContent ?? '').trim()
              ),
              rowsTail: (el.querySelector('.xterm-rows')?.textContent ?? '').slice(-200)
            })
          )
        }
      })
      .catch(() => null)
    const baseMessage = error instanceof Error ? error.message : String(error)
    throw new Error(
      `${baseMessage}\n[cold-reboot diag] serverTerminals=${JSON.stringify(serverSummary)} dom=${JSON.stringify(domDiag)}`
    )
  }

  await expect
    .poll(args.readDrawn, {
      timeout: 30_000,
      message: `Desktop pane ${args.leafId} never rendered ${args.expectedMarker}`
    })
    .toContain(args.expectedMarker)
}

test.describe('cold server reboot with dead PTYs: every pane becomes startable', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('old desktop on new server: reboot with dead PTYs lets every split pane start a fresh terminal', async ({
    testRepoPath
  }, testInfo) => {
    test.skip(packagedExecutableMissing, `${PACKAGED_EXECUTABLE_ENV} must point at a released Orca`)
    test.setTimeout(360_000)

    const host = await startHeadlessOracleHost('electron')
    try {
      const serverClient = cliClient(host)
      await serverClient.call('repo.add', { path: testRepoPath, kind: 'git' })
      const created = await serverClient.call<{ terminal: RuntimeTerminalCreate }>(
        'terminal.create',
        { worktree: `path:${testRepoPath}`, title: 'cold-old-host' }
      )
      const worktreeId = created.result.terminal.worktreeId
      const worktree = `id:${worktreeId}`

      const client = await launchPackagedPairedClient({
        executablePath: packagedExecutable!,
        offer: { pairingUrl: host.pairingUrl },
        testInfo,
        name: 'released desktop cold reboot'
      })
      try {
        await client.page
          .locator(`[data-worktree-id="${worktreeId}"] [data-worktree-card-surface]`)
          .click()
        await expect(client.page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })

        const [firstLeaf] = await drawnLeaves(client.page)
        await client.page.locator(`${PANE}[data-leaf-id="${firstLeaf}"] .xterm`).click()
        await client.page.keyboard.press(SPLIT_RIGHT)
        await expect(client.page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })

        const leaves = await drawnLeaves(client.page)
        expect(leaves).toHaveLength(2)

        await expect
          .poll(async () => (await listServerTerminals(host, worktree, true)).length, {
            timeout: 30_000,
            message: 'Server never had 2 live PTYs before cold reboot'
          })
          .toBe(2)

        // Ensure the newly split pane finishes its initial attach before cold reboot (avoids v1.4.280 #52597 pre-bind race).
        const secondLeaf = leaves.find((leaf) => leaf !== firstLeaf)!
        await startAndEchoPaneOnDesktop({
          page: client.page,
          host,
          worktree,
          leafId: secondLeaf,
          markerExpr: 'PRE_COLD_P2_$((40+0))',
          expectedMarker: 'PRE_COLD_P2_40',
          readDrawn: () =>
            client.page.locator(`${PANE}[data-leaf-id="${secondLeaf}"] .xterm-rows`).textContent()
        })

        // Reboot server and kill its PTY daemon so no PTYs survive.
        await host.restart({ cold: true })
        expect((await listServerTerminals(host, worktree, true)).length).toBe(0)
        await expectServerSnapshotNotStuckStarting(host, worktreeId, 2)
        await waitForDesktopReconnected(client.page, client.environmentId)

        for (const [index, leafId] of leaves.entries()) {
          const n = index + 1
          await startAndEchoPaneOnDesktop({
            page: client.page,
            host,
            worktree,
            leafId,
            markerExpr: `COLD_OLD_P${n}_$((40+${n}))`,
            expectedMarker: `COLD_OLD_P${n}_${40 + n}`,
            readDrawn: () =>
              client.page.locator(`${PANE}[data-leaf-id="${leafId}"] .xterm-rows`).textContent()
          })
        }
      } finally {
        await client.dispose()
      }
    } finally {
      await host.dispose()
    }
  })

  test('new desktop on new server: reboot with dead PTYs clears starting status and lets every pane start a fresh terminal', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(360_000)

    const host = await startHeadlessOracleHost('electron')
    let client: PairedElectronClient | null = null
    try {
      const serverClient = cliClient(host)
      const added = await serverClient.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      let worktreeId = ''
      await expect
        .poll(
          async () => {
            const listed = await serverClient.call<{ worktrees: { id: string }[] }>(
              'worktree.list',
              { repo: `id:${added.result.repo.id}` }
            )
            worktreeId = listed.result.worktrees[0]?.id ?? ''
            return worktreeId
          },
          { timeout: 30_000 }
        )
        .not.toBe('')
      const worktree = `id:${worktreeId}`

      const tab1Created = await serverClient.call<{ terminal: RuntimeTerminalCreate }>(
        'terminal.create',
        { worktree, title: 'cold-new-tab1' }
      )
      await serverClient.call('terminal.split', {
        terminal: tab1Created.result.terminal.handle,
        direction: 'vertical'
      })
      const tab2Created = await serverClient.call<{ terminal: RuntimeTerminalCreate }>(
        'terminal.create',
        { worktree, title: 'cold-new-tab2' }
      )

      const tab1HostId =
        tab1Created.result.terminal.tabId?.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0] ?? ''
      const tab2HostId =
        tab2Created.result.terminal.tabId?.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0] ?? ''
      expect(tab1HostId).not.toBe('')
      expect(tab2HostId).not.toBe('')
      const tab1WebId = toWebTerminalSurfaceTabId(tab1HostId)
      const tab2WebId = toWebTerminalSurfaceTabId(tab2HostId)

      let tab1Leaves: string[] = []
      let tab2Leaf = ''
      await expect
        .poll(
          async () => {
            const terminals = await listServerTerminals(host, worktree, true)
            tab1Leaves = terminals
              .filter((terminal) => terminal.tabId === tab1HostId)
              .map((terminal) => terminal.leafId)
            tab2Leaf = terminals.find((terminal) => terminal.tabId === tab2HostId)?.leafId ?? ''
            return tab1Leaves.length === 2 && tab2Leaf !== '' && terminals.length === 3
          },
          { timeout: 30_000, message: 'Server never had 3 live PTYs across 2 tabs before reboot' }
        )
        .toBe(true)

      client = await launchPairedElectronClient(
        { pairingUrl: host.pairingUrl },
        testInfo,
        'new-desktop-cold-reboot'
      )
      const desktop = client
      await expect
        .poll(
          () =>
            desktop.page.evaluate(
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
      await openTab(desktop, worktreeId, tab1WebId)
      await expect(desktop.page.locator(PANE)).toHaveCount(2, { timeout: 60_000 })

      // Reboot server and kill its PTY daemon so no PTYs survive.
      await host.restart({ cold: true })
      expect((await listServerTerminals(host, worktree, true)).length).toBe(0)
      await expectServerSnapshotNotStuckStarting(host, worktreeId, 3)
      await waitForDesktopReconnected(desktop.page, desktop.environmentId)

      const allPaneKeys = [
        ...tab1Leaves.map((leafId) => `${tab1WebId}:${leafId}`),
        `${tab2WebId}:${tab2Leaf}`
      ]
      // Must exit any bounded handle-wait starting state (never remain stuck in 'starting').
      await expect
        .poll(
          () =>
            desktop.page.evaluate(
              (keys) =>
                keys.filter((key) => {
                  const status =
                    window.__store?.getState().terminalPaneStartsByPaneKey[key]?.status ?? null
                  return status === 'starting' || status === 'resuming' || status === 'failed'
                }),
              allPaneKeys
            ),
          {
            timeout: 25_000,
            intervals: [500],
            message: 'Dead-PTY panes stayed stuck in starting/resuming/failed after cold reboot'
          }
        )
        .toEqual([])

      const readPaneSerialized = (webTabId: string, leafId: string) =>
        desktop.page.evaluate(
          ({ tabId, leaf }) => {
            const pane = window.__paneManagers
              ?.get(tabId)
              ?.getPanes?.()
              .find((entry) => entry.container.dataset.leafId === leaf)
            return pane?.serializeAddon?.serialize?.() ?? ''
          },
          { tabId: webTabId, leaf: leafId }
        )

      for (const [index, leafId] of tab1Leaves.entries()) {
        const n = index + 1
        await startAndEchoPaneOnDesktop({
          page: desktop.page,
          host,
          worktree,
          leafId,
          markerExpr: `COLD_NEW_P${n}_$((40+${n}))`,
          expectedMarker: `COLD_NEW_P${n}_${40 + n}`,
          readDrawn: () => readPaneSerialized(tab1WebId, leafId)
        })
      }

      // Background tab revealed after cold reboot must also start cleanly without endless spinner.
      await desktop.page.locator(`[data-testid="sortable-tab"][data-tab-id="${tab2WebId}"]`).click()
      await startAndEchoPaneOnDesktop({
        page: desktop.page,
        host,
        worktree,
        leafId: tab2Leaf,
        markerExpr: 'COLD_NEW_TAB2_$((40+3))',
        expectedMarker: 'COLD_NEW_TAB2_43',
        readDrawn: () => readPaneSerialized(tab2WebId, tab2Leaf)
      })
    } finally {
      await client?.dispose()
      await host.dispose()
    }
  })
})
