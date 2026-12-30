// Baseline: pinned released desktop/CLI split and close server panes, then reconnect to current serve after restart.
// Requires ORCA_CROSS_VERSION_PACKAGED_EXECUTABLE (the switch-on lane's servers job downloads the pinned release).
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './electron-app/orca-app'
import {
  cliClient,
  orcadNodeExecutable,
  startHeadlessOracleHost,
  type HeadlessHostKind
} from './server-hosts/headless-layout-oracle-hosts'
import {
  launchPackagedPairedClient,
  packagedExecutable,
  packagedExecutableMissing,
  PACKAGED_EXECUTABLE_ENV,
  runPackagedOrcaCli
} from './released-orca/packaged-old-orca'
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
import type { RuntimeTerminalCreate } from '../../src/shared/terminal/runtime/runtime-terminal-create-contract'

const scenario = (name: string, kind: HeadlessHostKind): string =>
  `${name}${kind === 'orcad' ? '.orcad' : ''}.layout-owner`

// Panes of the shown tab; other tabs keep theirs mounted but hidden.
const PANE = '.pane[data-leaf-id]:visible'
const TAB = '[data-testid="sortable-tab"]'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
// The released build's default split-right binding (definitions-core-4.ts at the pinned tag).
const SPLIT_RIGHT = process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+D'

const SERVERS: { kind: HeadlessHostKind; name: string }[] = [
  { kind: 'electron', name: 'new-server' },
  { kind: 'orcad', name: 'orcad' }
]

/** The current server, Electron serve or orcad, on a pinned port so restarts keep its clients. */
async function startServer(kind: HeadlessHostKind) {
  const host = await startHeadlessOracleHost(kind)
  return {
    client: cliClient(host),
    offer: { pairingUrl: host.pairingUrl },
    userDataDir: host.userDataDir,
    restartServeProcess: () => host.restart(),
    dispose: () => host.dispose()
  }
}

function drawnLeaves(page: Page): Promise<string[]> {
  return page.locator(PANE).evaluateAll((panes) => panes.map((pane) => pane.dataset.leafId ?? ''))
}

async function focusPane(page: Page, leafId: string): Promise<void> {
  await page.locator(`${PANE}[data-leaf-id="${leafId}"] .xterm`).click()
}

test.describe('layout compat: released desktop and CLI on the current server', () => {
  test.skip(packagedExecutableMissing, `${PACKAGED_EXECUTABLE_ENV} must point at a released Orca`)

  for (const server of SERVERS) {
    test(`old-desktop-on-${server.name}: split, close pane, server restart`, async ({
      testRepoPath
    }, testInfo) => {
      test.skip(server.kind === 'orcad' && !orcadNodeExecutable(), 'out/orcad is not built')
      test.setTimeout(300_000)
      const host = await startServer(server.kind)
      try {
        await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
        const created = await host.client.call<{ terminal: RuntimeTerminalCreate }>(
          'terminal.create',
          {
            worktree: `path:${testRepoPath}`,
            title: 'host-made'
          }
        )
        const worktreeId = created.result.terminal.worktreeId
        const worktree = `id:${worktreeId}`
        const client = await launchPackagedPairedClient({
          executablePath: packagedExecutable!,
          offer: host.offer,
          testInfo,
          name: 'released desktop'
        })
        try {
          const labels = new IdLabels()
          const steps: unknown[] = []
          const readObserved = async () => ({
            server: sessionTabsBaseline(await readSessionTabs(host.client, worktree), labels),
            serverTerminals: await readTerminals(host.client, worktree, labels),
            published: publishedLayoutBaseline(
              await readPublishedLayout(host.offer.pairingUrl, worktreeId),
              labels
            ),
            // A count: a tab's label follows its focused pane's shell title, which differs per machine.
            oldDesktopTabs: await client.page.locator(TAB).count(),
            oldDesktopPanes: (await drawnLeaves(client.page)).map((id) => labels.label('leaf', id))
          })
          type Observed = Awaited<ReturnType<typeof readObserved>>
          const publishedPanes = (published: Observed['published']) =>
            (published?.tabs ?? []).reduce(
              (sum, tab) => sum + ('panes' in tab ? (tab.panes?.length ?? 0) : 0),
              0
            )
          const record = async (
            step: string,
            ready?: (value: Observed) => boolean
          ): Promise<void> => {
            const observed = ready ? await readUntil(readObserved, ready) : await readObserved()
            steps.push({ step, ...observed })
          }

          // Before the old desktop opens the workspace, so a later step's change is the desktop's.
          await record('paired, workspace not opened')
          await client.page
            .locator(`[data-worktree-id="${worktreeId}"] [data-worktree-card-surface]`)
            .click()
          await expect(client.page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
          // Old server: the released desktop opens a tab of its own and draws it. New: it draws the server's.
          await record(
            'old desktop opens the server workspace',
            (value) => value.oldDesktopTabs > 0 && value.oldDesktopPanes.length > 0
          )

          const [firstLeaf] = await drawnLeaves(client.page)
          await focusPane(client.page, firstLeaf!)
          await client.page.keyboard.press(SPLIT_RIGHT)
          await expect(client.page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })
          await record(
            'old desktop splits right',
            (value) =>
              value.server.rows.length >= 2 &&
              value.server.rows.every(
                (row) =>
                  row.type !== 'terminal' || (row.pty !== null && typeof row.tree === 'object')
              ) &&
              value.serverTerminals.length >= 2 &&
              publishedPanes(value.published) >= 2 &&
              value.oldDesktopPanes.length >= 2
          )

          const secondLeaf = (await drawnLeaves(client.page)).find((leaf) => leaf !== firstLeaf)!
          await focusPane(client.page, secondLeaf)
          await client.page.keyboard.press(`${MOD}+w`)
          const confirm = client.page.getByRole('button', { name: 'Stop and Close' })
          await expect
            .poll(async () => {
              if (await confirm.isVisible().catch(() => false)) {
                await confirm.click()
              }
              return client.page.locator(PANE).count()
            })
            .toBe(1)
          await record(
            'old desktop closes the new pane',
            (value) =>
              value.server.rows.length <= 1 &&
              value.serverTerminals.length <= 1 &&
              publishedPanes(value.published) <= 1 &&
              value.oldDesktopPanes.length <= 1
          )

          await host.restartServeProcess()
          await expectReconnectedPaneEcho({
            page: client.page,
            environmentId: client.environmentId,
            leafId: firstLeaf!,
            host: host.client,
            worktree,
            // The packaged client draws with the DOM renderer (packaged-old-orca.ts), so rows are text.
            readDrawn: () =>
              client.page.locator(`${PANE}[data-leaf-id="${firstLeaf}"] .xterm-rows`).textContent()
          })
          await expect(client.page.locator(PANE)).toHaveCount(1)
          await record(
            'after server restart',
            (value) =>
              value.server.rows.length > 0 &&
              value.serverTerminals.length > 0 &&
              publishedPanes(value.published) > 0 &&
              value.oldDesktopPanes.length > 0
          )

          await expectLayoutCompatBaseline(
            testInfo,
            scenario('old-desktop-on-new-server', server.kind),
            {
              oldDesktopVersion: client.version,
              steps
            }
          )
        } finally {
          await client.dispose()
        }
      } finally {
        await host.dispose()
      }
    })

    test(`old-cli-terminal-create on ${server.name}: the released CLI creates a terminal`, async ({
      testRepoPath
    }, testInfo) => {
      test.skip(server.kind === 'orcad' && !orcadNodeExecutable(), 'out/orcad is not built')
      test.setTimeout(180_000)
      const host = await startServer(server.kind)
      try {
        await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
        const run = await runPackagedOrcaCli(packagedExecutable!, host.userDataDir, [
          'terminal',
          'create',
          '--worktree',
          `path:${testRepoPath}`,
          '--title',
          'old-cli',
          '--json'
        ])
        const result = run.json?.result
        const terminal: object =
          result &&
          typeof result === 'object' &&
          'terminal' in result &&
          result.terminal &&
          typeof result.terminal === 'object'
            ? result.terminal
            : {}
        const labels = new IdLabels()
        const listed = await readSessionTabs(host.client, `path:${testRepoPath}`)
        await expectLayoutCompatBaseline(
          testInfo,
          scenario('old-cli-terminal-create', server.kind),
          {
            exitCode: run.code,
            ok: run.json?.ok ?? null,
            error: run.json?.error?.code ?? null,
            // Which fields the old CLI got back, and whether it can name the PTY and process.
            resultFields: Object.keys(terminal).sort(),
            ptyId: labels.pty(
              'ptyId' in terminal && typeof terminal.ptyId === 'string' ? terminal.ptyId : null
            ),
            server: sessionTabsBaseline(listed, labels)
          }
        )
      } finally {
        await host.dispose()
      }
    })
  }

  // A desktop with its window open serving the old desktop: no restart, the server's window stays up.
  test('old-desktop-on-windowed-server: split and close a pane on a desktop with its window open', async ({
    orcaPage
  }, testInfo) => {
    test.setTimeout(300_000)
    const worktreeId = await orcaPage.evaluate(() => window.__store!.getState().activeWorktreeId)
    expect(worktreeId).not.toBeNull()
    const offer = await orcaPage.evaluate(() =>
      window.api.mobile.getRuntimePairingUrl({ address: '127.0.0.1', reach: 'this-computer' })
    )
    if (!offer.available) {
      throw new Error('the windowed server could not mint a pairing offer')
    }
    const client = await launchPackagedPairedClient({
      executablePath: packagedExecutable!,
      offer: { pairingUrl: offer.pairingUrl },
      testInfo,
      name: 'released desktop'
    })
    // Terminal tabs and their panes in the server's published layout, the copy its window draws.
    const serverPanes = async () => {
      const tabs = (await readPublishedLayout(offer.pairingUrl, worktreeId!))?.tabs ?? []
      const terminals = tabs.filter((tab) => tab.terminal)
      return {
        tabs: terminals.length,
        panes: terminals.reduce((sum, tab) => sum + tab.terminal!.panes.length, 0)
      }
    }
    try {
      await client.page
        .locator(`[data-worktree-id="${worktreeId}"] [data-worktree-card-surface]`)
        .click()
      await expect(client.page.locator(PANE)).toHaveCount(1, { timeout: 60_000 })
      const opened = await readUntil(serverPanes, (value) => value.tabs > 0 && value.panes > 0)
      expect(opened.tabs, 'the server lists a terminal tab').toBeGreaterThan(0)

      const [firstLeaf] = await drawnLeaves(client.page)
      await focusPane(client.page, firstLeaf!)
      await client.page.keyboard.press(SPLIT_RIGHT)
      await expect(client.page.locator(PANE)).toHaveCount(2, { timeout: 30_000 })
      // The split lands in one of the server's tabs; no tab is added or lost.
      await expect
        .poll(serverPanes, { timeout: 30_000 })
        .toEqual({ tabs: opened.tabs, panes: opened.panes + 1 })

      const secondLeaf = (await drawnLeaves(client.page)).find((leaf) => leaf !== firstLeaf)!
      await focusPane(client.page, secondLeaf)
      await client.page.keyboard.press(`${MOD}+w`)
      const confirm = client.page.getByRole('button', { name: 'Stop and Close' })
      await expect
        .poll(async () => {
          if (await confirm.isVisible().catch(() => false)) {
            await confirm.click()
          }
          return client.page.locator(PANE).count()
        })
        .toBe(1)
      await expect.poll(serverPanes, { timeout: 30_000 }).toEqual(opened)
      // Still closed once the old desktop has heard the server's next updates.
      await client.page.waitForTimeout(2_000)
      await expect(client.page.locator(PANE)).toHaveCount(1)
    } finally {
      await client.dispose()
    }
  })
})
