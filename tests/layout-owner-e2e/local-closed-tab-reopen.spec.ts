// A local workspace keeps the window's own reopen stack: Cmd/Ctrl+Shift+T brings a closed terminal back where it was, with its name and color.
import { expect, test } from './helpers/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

type ShownTab = { title: string | null; color: string | null }

test('Cmd/Ctrl+Shift+T reopens a closed local terminal at its place with its name and color', async ({
  orcaPage
}) => {
  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const shown = (): Promise<ShownTab[]> =>
    orcaPage.evaluate((id) => {
      const state = window.__store!.getState()
      const group = state.groupsByWorktree[id]?.find(
        (entry) => entry.id === state.activeGroupIdByWorktree[id]
      )
      const tabs = state.unifiedTabsByWorktree[id] ?? []
      return (group?.tabOrder ?? []).flatMap((tabId) => {
        const tab = tabs.find((entry) => entry.id === tabId)
        return tab?.contentType === 'terminal'
          ? [{ title: tab.customLabel ?? null, color: tab.color ?? null }]
          : []
      })
    }, worktreeId)

  // Three terminals; the middle one is named and colored, then closed.
  const closingId = await orcaPage.evaluate((id) => {
    const state = window.__store!.getState()
    state.createTab(id)
    const closing = state.createTab(id)
    state.createTab(id)
    state.setTabCustomTitle(closing.id, 'local-reopen-probe')
    state.setTabColor(closing.id, 'red')
    return closing.id
  }, worktreeId)
  let before: ShownTab[] = []
  await expect
    .poll(async () => (before = await shown()).some((tab) => tab.title === 'local-reopen-probe'), {
      timeout: 30_000
    })
    .toBe(true)
  const index = before.findIndex((tab) => tab.title === 'local-reopen-probe')
  expect(before[index]).toEqual({ title: 'local-reopen-probe', color: 'red' })

  await orcaPage.evaluate((tabId) => window.__store!.getState().closeTab(tabId), closingId)
  await expect
    .poll(async () => (await shown()).some((tab) => tab.title === 'local-reopen-probe'))
    .toBe(false)

  await orcaPage.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+T' : 'Control+Shift+T')
  await expect
    .poll(shown, { timeout: 30_000, message: 'The closed terminal did not come back where it was' })
    .toEqual(before)
})
