/**
 * Switch-on multi-client agreement (ORCA_LAYOUT_OWNER=main, ORCA_SERVER_LAYOUT_OWNER=main):
 * Two paired desktops (A and B) plus a phone (speaking mobile capabilities via Desktop A's mobile
 * pairing to the server) create and close terminal tabs in turn; every client and the server agree,
 * and closed tabs drop their PTY bindings on both desktops.
 */
import type { Page } from '@stablyai/playwright-test'
import type { RuntimeMobileSessionTabsResult } from '../../src/shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  createDesktopMobilePairingOffer,
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileSocket } from './helpers/paired-mobile-client'
import {
  expectFrameDrawnTreeMatchesServer,
  readServerLayout,
  serverTree,
  type Tree
} from './helpers/paired-desktop-server-layout'
import { openTab, waitForWorktree } from './helpers/paired-desktop-server-terminal-tab'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const terminalTabIds = (tree: Tree): string[] =>
  tree.flatMap((group) => group.tabs.filter((tab) => tab.kind === 'terminal').map((tab) => tab.id))

function desktopTab(page: Page, webTabId: string) {
  return page.locator(`[data-testid="sortable-tab"][data-tab-id="${webTabId}"]`)
}

async function waitForDesktopWorktree(page: Page, worktreeId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((worktree) => worktree.id === id) ?? false,
          worktreeId
        ),
      { timeout: 60_000, message: `Paired desktop never listed workspace ${worktreeId}` }
    )
    .toBe(true)
}

async function createTabFromDesktop(
  page: Page,
  known: ReadonlySet<string>,
  worktreeId: string
): Promise<string> {
  await page.getByRole('button', { name: 'New tab' }).click({ force: true })
  await page
    .getByRole('button', { name: /New Terminal/i })
    .first()
    .click()
  let created = ''
  await expect
    .poll(
      async () => {
        const ids = await page.evaluate(
          (ws) => (window.__store?.getState().tabsByWorktree[ws] ?? []).map((t) => t.id),
          worktreeId
        )
        created = ids.find((id) => !known.has(id)) ?? ''
        return created
      },
      { timeout: 60_000, message: 'Desktop never showed its newly created server terminal tab' }
    )
    .not.toBe('')
  return created
}

async function closeTabFromDesktop(page: Page, webTabId: string): Promise<void> {
  // Only the active tab shows its close button, so select the tab first.
  await desktopTab(page, webTabId).click()
  await desktopTab(page, webTabId).locator('[data-tab-close-button="true"]').click({ force: true })
}

let nextPhoneReqId = 1
async function phoneCall<T>(
  socket: PairedMobileSocket,
  executionHost: string,
  method: string,
  params: unknown
): Promise<T> {
  const id = `phone-req-${nextPhoneReqId++}`
  socket.send(id, method, params, executionHost)
  let reply: PairedMobileSocket['frames'][number] | undefined
  await expect
    .poll(
      () => {
        reply = socket.frames.find((frame) => frame.id === id)
        return Boolean(reply)
      },
      { timeout: 30_000, message: `Phone request ${method} (${id}) never answered` }
    )
    .toBe(true)
  if (!reply?.ok) {
    throw new Error(`Phone ${method} failed: ${JSON.stringify(reply?.error)}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: phone RPC result is checked by the test assertions that follow.
  return reply.result as T
}

async function phoneTerminalTabIds(
  socket: PairedMobileSocket,
  executionHost: string,
  worktreeId: string
): Promise<string[]> {
  const listed = await phoneCall<RuntimeMobileSessionTabsResult>(
    socket,
    executionHost,
    'session.tabs.list',
    { worktree: `id:${worktreeId}` }
  )
  return [
    ...new Set(
      listed.tabs.flatMap((tab) =>
        tab.type === 'terminal' ? [toWebTerminalSurfaceTabId(tab.parentTabId)] : []
      )
    )
  ].sort()
}

test.describe('two paired desktops and a phone agree on creates and closes', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('create and close from desktop A, desktop B, and phone all converge with no stale bindings', async ({
    testRepoPath
  }, testInfo) => {
    test.setTimeout(420_000)
    const host = await launchHeadlessPairedRuntimeHost()
    const clients: PairedElectronClient[] = []
    let disposePhone: (() => void) | null = null
    try {
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      const worktreeId = await waitForWorktree(host, added.result.repo.id)
      const seed = await host.client.call<{ tab: { id: string } }>('session.tabs.createTerminal', {
        worktree: `id:${worktreeId}`,
        activate: false,
        select: false,
        navigation: 'caller'
      })
      const seedWebId = toWebTerminalSurfaceTabId(
        seed.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )

      const desktopA = await launchPairedElectronClient(host.offer, testInfo, 'multi-desktop-a')
      clients.push(desktopA)
      const desktopB = await launchPairedElectronClient(host.offer, testInfo, 'multi-desktop-b')
      clients.push(desktopB)

      await waitForDesktopWorktree(desktopA.page, worktreeId)
      await waitForDesktopWorktree(desktopB.page, worktreeId)
      await openTab(desktopA, worktreeId, seedWebId)
      await openTab(desktopB, worktreeId, seedWebId)

      const phone = pairMobileClient(await createDesktopMobilePairingOffer(desktopA.page))
      disposePhone = phone.dispose
      const phoneSocket = await phone.openSocket()
      const phoneHost = `runtime:${desktopA.environmentId}`

      const expectAllAgree = async (expectedIds: readonly string[], label: string) => {
        const expected = [...expectedIds].sort()
        await expect
          .poll(
            async () => {
              const tree = serverTree(await readServerLayout(host, worktreeId))
              return tree ? terminalTabIds(tree).sort() : null
            },
            { timeout: 30_000, message: `Server never settled to expected tabs (${label})` }
          )
          .toEqual(expected)
        const treeA = await expectFrameDrawnTreeMatchesServer(
          host,
          desktopA,
          worktreeId,
          `Desktop A disagreed with server (${label})`
        )
        const treeB = await expectFrameDrawnTreeMatchesServer(
          host,
          desktopB,
          worktreeId,
          `Desktop B disagreed with server (${label})`
        )
        expect(terminalTabIds(treeA).sort(), `Desktop A tabs (${label})`).toEqual(expected)
        expect(terminalTabIds(treeB).sort(), `Desktop B tabs (${label})`).toEqual(expected)
        await expect
          .poll(() => phoneTerminalTabIds(phoneSocket, phoneHost, worktreeId), {
            timeout: 30_000,
            message: `Phone disagreed with server (${label})`
          })
          .toEqual(expected)
      }

      await expectAllAgree([seedWebId], 'initial seed')

      const tabFromA = await createTabFromDesktop(desktopA.page, new Set([seedWebId]), worktreeId)
      await expectAllAgree([seedWebId, tabFromA], 'after desktop A create')

      const tabFromB = await createTabFromDesktop(
        desktopB.page,
        new Set([seedWebId, tabFromA]),
        worktreeId
      )
      await expectAllAgree([seedWebId, tabFromA, tabFromB], 'after desktop B create')

      const phoneCreated = await phoneCall<{ tab: { id: string } }>(
        phoneSocket,
        phoneHost,
        'session.tabs.createTerminal',
        { worktree: `id:${worktreeId}`, activate: false, select: false, navigation: 'caller' }
      )
      const tabFromPhone = toWebTerminalSurfaceTabId(
        phoneCreated.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      )
      await expectAllAgree([seedWebId, tabFromA, tabFromB, tabFromPhone], 'after phone create')

      // Mount every tab on both desktops so closing tests real binding retirement on both sides.
      for (const webId of [tabFromA, tabFromB, tabFromPhone]) {
        await openTab(desktopA, worktreeId, webId)
        await openTab(desktopB, worktreeId, webId)
      }

      // Close Desktop A's tab from Desktop B.
      await closeTabFromDesktop(desktopB.page, tabFromA)
      await expectAllAgree([seedWebId, tabFromB, tabFromPhone], 'after desktop B closes A tab')

      // Close Desktop B's tab from Phone.
      await phoneCall(phoneSocket, phoneHost, 'session.tabs.close', {
        worktree: `id:${worktreeId}`,
        tabId: toHostSessionTabId(tabFromB)
      })
      await expectAllAgree([seedWebId, tabFromPhone], 'after phone closes B tab')

      // Close Phone's tab from Desktop A.
      await closeTabFromDesktop(desktopA.page, tabFromPhone)
      await expectAllAgree([seedWebId], 'after desktop A closes phone tab')

      // Neither desktop may retain ptyIdsByTabId for any closed tab.
      for (const [label, client] of [
        ['desktopA', desktopA],
        ['desktopB', desktopB]
      ] as const) {
        const leftover = await client.page.evaluate(
          (closedIds) => {
            const state = window.__store!.getState()
            return closedIds.filter(
              (id) => id in state.ptyIdsByTabId || id in state.terminalLayoutsByTabId
            )
          },
          [tabFromA, tabFromB, tabFromPhone]
        )
        expect(leftover, `${label} retained bindings for closed tabs`).toEqual([])
      }
    } finally {
      disposePhone?.()
      await Promise.allSettled([...clients.map((c) => c.dispose()), host.dispose()])
    }
  })
})
