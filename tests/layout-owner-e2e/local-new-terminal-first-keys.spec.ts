/**
 * Keys typed into a new local terminal before main's start binds it reach the shell.
 * With main starting every terminal, the pane mounts before its terminal exists; it must hold
 * what was typed. Main's start is held back and typing happens on the first frame the pane has no
 * terminal, so the race does not depend on the machine's speed.
 */
import { expect, test } from './electron-app/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../e2e/desktop/renderer-probes/store'
import { delayWindowTabTerminalCreate } from './electron-app/window-tab-main-start-harness'

test('keys typed before a new local terminal binds reach its shell', async ({
  orcaPage: page,
  electronApp
}) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(() => window.__store!.getState().setActiveView('terminal'))
  const tabIds = (): Promise<string[]> =>
    page.evaluate(
      (id) => (window.__store?.getState().tabsByWorktree[id] ?? []).map((t) => t.id),
      worktreeId
    )
  await expect.poll(async () => (await tabIds()).length, { timeout: 60_000 }).toBeGreaterThan(0)
  const before = await tabIds()
  // Hold main's terminal spawn after main writes the tab so the new pane mounts with no terminal.
  await delayWindowTabTerminalCreate(electronApp, '', 1_500, { writeTabFirst: true })
  await page.evaluate((known) => {
    const knownIds = new Set(known)
    const tick = (): void => {
      const s = window.__store!.getState()
      const fresh = (s.tabsByWorktree[s.activeWorktreeId ?? ''] ?? []).find(
        (t) => !knownIds.has(t.id)
      )
      const pane = fresh ? window.__paneManagers?.get(fresh.id)?.getPanes?.()[0] : undefined
      if (fresh && pane && !pane.container.dataset.ptyId) {
        document.body.dataset.typedBeforeBind = fresh.id
        pane.terminal.input("echo LOCAL''_FIRST\r", true)
        return
      }
      if (!(fresh && pane?.container.dataset.ptyId)) {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  }, before)
  await page.evaluate(async (wt) => {
    const s = window.__store!.getState()
    await s.openNewTerminalTabInActiveWorkspace(s.activeGroupIdByWorktree[wt]!)
  }, worktreeId)
  let created = ''
  await expect
    .poll(async () => (created = (await tabIds()).find((id) => !before.includes(id)) ?? ''), {
      timeout: 30_000
    })
    .not.toBe('')
  // The oracle needs the race: the keys went in while the pane had no terminal.
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.typedBeforeBind ?? null), {
      timeout: 30_000
    })
    .toBe(created)
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window.__paneManagers?.get(id)?.getPanes?.()[0]?.serializeAddon?.serialize?.() ?? '',
          created
        ),
      { timeout: 30_000 }
    )
    .toContain('LOCAL_FIRST')
})
