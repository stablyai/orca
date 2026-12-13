// A plain tab created in a workspace the window is not showing starts when its pane first mounts,
// as with the switch off; a CLI create starts at once.

import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { switchToWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

const BACKGROUND_TABS = 4

async function createWorktree(page: Page, name: string): Promise<string> {
  return page.evaluate(async (worktreeName) => {
    const state = window.__store!.getState()
    const repoId = state.allWorktrees()[0]?.repoId
    if (!repoId) {
      throw new Error('seed repo was not loaded')
    }
    return (await state.createWorktree(repoId, worktreeName, undefined, 'skip')).worktree.id
  }, name)
}

/** The workspace's terminals main runs, by tab. */
async function liveTerminalTabs(page: Page, worktreeId: string): Promise<string[]> {
  // Read in the page, so the reply's shape is checked where it is plain data.
  return page.evaluate(async (id) => {
    const reply: unknown = await window.api.runtime.call({
      method: 'terminal.list',
      params: { worktree: `id:${id}` }
    })
    const result = reply && typeof reply === 'object' && 'result' in reply ? reply.result : null
    const terminals =
      result && typeof result === 'object' && 'terminals' in result ? result.terminals : null
    return (Array.isArray(terminals) ? terminals : [])
      .filter((t) => t?.connected === true && typeof t.tabId === 'string')
      .map((t) => String(t.tabId))
  }, worktreeId)
}

async function storedTabIds(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(async (id) => {
    const session = await window.api.session.get()
    return (session.tabsByWorktree?.[id] ?? []).map((row) => row.id)
  }, worktreeId)
}

async function createBackgroundTab(page: Page, worktreeId: string): Promise<string> {
  return page.evaluate(
    (id) => window.__store!.getState().createTab(id, undefined, undefined, { activate: false }).id,
    worktreeId
  )
}

test('a plain tab in a workspace the window is not showing starts on first view, also after a quit', async ({
  testRepoPath
}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'layout-owner path only')
  const session = createRestartSession(testInfo)
  const keepFailures: string[] = []
  const onStderr = (chunk: string): void => {
    if (chunk.includes('could not keep the pane of a failed start')) {
      keepFailures.push(chunk)
    }
  }
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const first = await session.launch({ onStderr })
    app = first.app
    await waitForSessionReady(first.page)
    await attachRepoAndOpenTerminal(first.page, testRepoPath)
    const stamp = Date.now()
    const worktrees: string[] = []
    for (let i = 0; i < BACKGROUND_TABS; i += 1) {
      worktrees.push(await createWorktree(first.page, `bg-tab-${stamp}-${i}`))
    }
    const tabs: string[] = []
    for (const id of worktrees) {
      tabs.push(await createBackgroundTab(first.page, id))
    }
    // Main recorded every tab, and ran none of them.
    for (const [i, id] of worktrees.entries()) {
      await expect.poll(() => storedTabIds(first.page, id), { timeout: 15_000 }).toEqual([tabs[i]])
    }
    await first.page.waitForTimeout(2_000)
    for (const id of worktrees) {
      expect(await liveTerminalTabs(first.page, id)).toEqual([])
    }

    // A CLI create runs its terminal at once, shown or not.
    const cliWorktree = await createWorktree(first.page, `bg-cli-${stamp}`)
    const cliReply = await first.page.evaluate(
      (id) =>
        window.api.runtime.call({
          method: 'terminal.create',
          params: { worktree: `id:${id}`, activate: false, presentation: 'background' }
        }),
      cliWorktree
    )
    expect(JSON.stringify(cliReply)).toContain('"ok":true')
    await expect
      .poll(() => liveTerminalTabs(first.page, cliWorktree), { timeout: 15_000 })
      .toHaveLength(1)

    // First view starts that workspace's tab, and only it.
    await switchToWorktree(first.page, worktrees[0])
    await expect
      .poll(() => liveTerminalTabs(first.page, worktrees[0]), { timeout: 20_000 })
      .toEqual([tabs[0]])
    for (const id of worktrees.slice(1)) {
      expect(await liveTerminalTabs(first.page, id)).toEqual([])
    }

    // Quit right after a shown tab's create, so its start may be in flight.
    await first.page.evaluate((id) => {
      window.__store!.getState().createTab(id)
    }, worktrees[0])
    await session.close(app)
    app = undefined
    expect(keepFailures).toEqual([])

    const second = await session.launch({ onStderr })
    app = second.app
    await waitForSessionReady(second.page)
    // Every tab came back, none started before its view.
    for (const [i, id] of worktrees.entries()) {
      expect(await storedTabIds(second.page, id)).toContain(tabs[i])
    }
    for (const id of worktrees.slice(1)) {
      expect(await liveTerminalTabs(second.page, id)).toEqual([])
    }
    await switchToWorktree(second.page, worktrees[1])
    await expect
      .poll(() => liveTerminalTabs(second.page, worktrees[1]), { timeout: 20_000 })
      .toEqual([tabs[1]])
  } finally {
    await session.dispose(app)
  }
})
