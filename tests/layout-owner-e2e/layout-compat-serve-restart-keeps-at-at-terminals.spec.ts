// #23429 (fixed by #26022): retain desktop/CLI daemon @@ PTYs beside a serve-minted PTY across serve restart.
// Compare host inventory/layout and the reconnected desktop against the baseline.
import { expect, test } from './electron-app/orca-app'
import { launchHeadlessPairedRuntimeHost } from './server-hosts/headless-paired-runtime-host'
import { launchPairedElectronClient } from './paired-clients/paired-electron-client'
import {
  expectLayoutCompatBaseline,
  expectReconnectedPaneEcho,
  IdLabels,
  publishedLayoutBaseline,
  readPublishedLayout,
  readSessionTabs,
  readTerminals,
  readUntil,
  sessionTabsBaseline
} from './layout-checks/layout-compat-baseline'
import { readTerminalAccessibilityText } from '../e2e/terminal/input/terminal-accessibility-tree'
import type { RuntimeTerminalCreate } from '../../src/shared/terminal/runtime/runtime-terminal-create-contract'

const PANE = '.pane[data-leaf-id]:visible'
const TAB = '[data-testid="sortable-tab"]'
// tab1 is the desktop's, tab2 the CLI's, tab3 serve's; the published orders seen after a restart.
const RESTART_ORDERS = [
  ['tab1', 'tab2', 'tab3'],
  ['tab1', 'tab3', 'tab2']
]

/** An untitled row is named by its repo folder (with optional ordinal suffix ` · N`); kept, but position-free. */
function positionalTitle(title: string, index: number): string {
  if (/^Terminal \d+$/.test(title)) {
    expect(title).toBe(`Terminal ${index + 1}`)
    return 'Terminal <position>'
  }
  const repoMatch = /^<repo>(?: · (\d+))?$/.exec(title)
  if (!repoMatch) {
    return title
  }
  const position = repoMatch[1] ? Number(repoMatch[1]) : 1
  expect(position).toBe(index + 1)
  return '<repo> <position>'
}

test('serve-restart-keeps-@@-terminals: desktop, CLI and serve terminals survive a serve restart', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(240_000)
  const host = await launchHeadlessPairedRuntimeHost({ pinnedServePort: true })
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    const desktop = await launchPairedElectronClient(host.offer, testInfo, 'serve restart')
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
          { timeout: 60_000 }
        )
        .not.toBe('')
      const worktree = `id:${worktreeId}`
      // Opening an empty server workspace makes the desktop create its first terminal there.
      await page.evaluate((id) => window.__store?.getState().setActiveWorktree(id), worktreeId)
      await expect(page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
      const cli = await host.client.call<{ terminal: RuntimeTerminalCreate }>('terminal.create', {
        worktree,
        title: 'cli-created'
      })
      // The CLI's tab is placed after its reply; wait for it so the tab order is fixed.
      await expect
        .poll(async () => (await readSessionTabs(host.client, worktree)).tabs.length)
        .toBe(2)
      const served = await host.client.call<{ tab: { parentTabId: string } }>(
        'session.tabs.createTerminal',
        { worktree, activate: false, select: false, navigation: 'caller' }
      )

      const labels = new IdLabels()
      const read = async () => ({
        server: sessionTabsBaseline(await readSessionTabs(host.client, worktree), labels),
        terminals: await readTerminals(host.client, worktree, labels),
        published: publishedLayoutBaseline(
          await readPublishedLayout(host.offer.pairingUrl, worktreeId),
          labels
        ),
        desktopTabs: await page.locator(TAB).count(),
        desktopPanes: await page.locator(PANE).count()
      })
      await expect
        .poll(async () => (await readSessionTabs(host.client, worktree)).tabs.length)
        .toBe(3)
      const before = await readUntil(
        read,
        (value) =>
          value.server.rows.length >= 3 &&
          value.terminals.length >= 3 &&
          (value.published?.tabs.length ?? 0) >= 3 &&
          value.desktopTabs >= 3 &&
          value.desktopPanes >= 1
      )

      await host.restartServeProcess()
      // The restarted server lists its terminals a moment after it answers; this scenario is that they come back.
      await expect
        .poll(async () => (await readTerminals(host.client, worktree, labels)).length, {
          timeout: 60_000
        })
        .toBe(before.terminals.length)
      // Wait for the desktop itself to reconnect and echo a post-restart pane before sampling.
      await expect
        .poll(
          () =>
            page.evaluate(
              async (selector) =>
                (await window.api.runtimeEnvironments.getStatus({ selector, timeoutMs: 5_000 })).ok,
              desktop.environmentId
            ),
          { timeout: 60_000 }
        )
        .toBe(true)
      await expect(page.locator(PANE)).not.toHaveCount(0, { timeout: 60_000 })
      const visibleLeafId = await page.locator(PANE).first().getAttribute('data-leaf-id')
      expect(visibleLeafId).toBeTruthy()
      await expectReconnectedPaneEcho({
        page,
        environmentId: desktop.environmentId,
        leafId: visibleLeafId!,
        host: host.client,
        worktree,
        readDrawn: async () =>
          readTerminalAccessibilityText(
            page,
            (await page.evaluate(() => window.__store?.getState().activeTabId)) ?? ''
          )
      })
      const settled = await readUntil(
        read,
        (value) =>
          value.server.rows.length >= before.server.rows.length &&
          value.terminals.length >= before.terminals.length &&
          (value.published?.tabs.length ?? 0) >= (before.published?.tabs.length ?? 0) &&
          value.desktopTabs >= before.desktopTabs &&
          value.desktopPanes >= before.desktopPanes
      )
      // Main changes order on restart: accept identical tabs in any list order and either observed published order.
      // Canonicalize only those observed variations; other changes must fail.
      expect(settled.server.groups).toHaveLength(1)
      const canonicalSelection = before.server.groups[0]!.active
      expect(settled.server.groups[0]!.tabs.toSorted()).toEqual(RESTART_ORDERS[0])
      // Selection follows the first listed tab; group selection may also retain the desktop’s tab.
      const firstListed = settled.server.groups[0]!.tabs[0]
      expect(settled.server.activeTab).toBe(firstListed)
      expect([canonicalSelection, firstListed]).toContain(settled.server.groups[0]!.active)
      const published = settled.published?.groups
      expect(published).toHaveLength(1)
      expect(
        RESTART_ORDERS.some((order) => JSON.stringify(order) === JSON.stringify(published?.[0])),
        `published order after the restart: ${JSON.stringify(published)}`
      ).toBe(true)
      expect(settled.published?.tabs.map((tab) => tab.tab)).toEqual(published?.[0])
      const canonical = RESTART_ORDERS[0]!
      const byCanonical = (a: { tab: string | null }, b: { tab: string | null }) =>
        canonical.indexOf(a.tab ?? '') - canonical.indexOf(b.tab ?? '')
      const after = {
        ...settled,
        server: {
          ...settled.server,
          activeTab: '<first listed>',
          groups: [{ active: '<desktop tab or first listed>', tabs: canonical }],
          rows: settled.server.rows
            .map((row, index) => ({ ...row, title: positionalTitle(row.title, index) }))
            .toSorted(byCanonical)
        },
        published: settled.published && {
          ...settled.published,
          groups: [canonical],
          tabs: settled.published.tabs.toSorted(byCanonical)
        }
      }

      // Main names an untitled terminal by its ordinal ("Terminal 1"), in rows and terminal.list alike.
      const scenario = 'serve-restart-keeps-@@-terminals.layout-owner'
      await expectLayoutCompatBaseline(testInfo, scenario, {
        created: {
          cli: labels.pty(cli.result.terminal.ptyId),
          serve: labels.label('tab', served.result.tab.parentTabId)
        },
        before,
        after
      })
    } finally {
      await desktop.dispose()
    }
  } finally {
    await host.dispose()
  }
})
