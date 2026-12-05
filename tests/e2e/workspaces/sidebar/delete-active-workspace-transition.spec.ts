import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { openSidebarWorkspaceComposer } from './sidebar-project-dialog'
import { dismissSetupScriptPrompts } from './sidebar-setup-prompt'
import {
  getActiveWorktreeId,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { createTerminalTabFromMenu } from '../../terminal/layout/terminal-tab-menu'
import { waitForActiveTerminalManager } from '../../terminal/layout/terminal-pane-operations'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'

type Sample = { active: string | null; rowPresent: boolean }

async function createWorkspace(page: Page, name: string): Promise<void> {
  await openSidebarWorkspaceComposer(page)
  const dialog = page.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
  await expect(dialog).toBeVisible()
  await dialog.getByPlaceholder(/Type a name/i).fill(name)
  await dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i }).click()
  await expect(dialog).toBeHidden({ timeout: 20_000 })
}

// Records every store update until the row is gone, so the test can see whether selection left first.
function recordUntilRowGone(page: Page, deletedId: string): Promise<Sample[]> {
  return page.evaluate(
    (id) =>
      new Promise<Sample[]>((resolve, reject) => {
        const store = window.__store
        if (!store) {
          reject(new Error('window.__store is not available'))
          return
        }
        const sample = (state: ReturnType<typeof store.getState>): Sample => ({
          active: state.activeWorktreeId ?? null,
          rowPresent: Object.values(state.worktreesByRepo).some((rows) =>
            rows.some((row) => row.id === id)
          )
        })
        const timeline = [sample(store.getState())]
        const stop = store.subscribe((state) => {
          const next = sample(state)
          timeline.push(next)
          if (!next.rowPresent) {
            stop()
            resolve(timeline)
          }
        })
      }),
    deletedId
  )
}

test('deleting the open workspace switches away before its row is torn down', async ({
  orcaPage
}) => {
  // Why: creating a workspace and starting its shell takes most of the budget on a cold profile.
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  await dismissSetupScriptPrompts(orcaPage)
  const siblingId = await waitForActiveWorktree(orcaPage)

  const name = `delete-transition-${Date.now()}`
  await createWorkspace(orcaPage, name)
  await expect(
    orcaPage.locator('[role="option"][aria-current="page"]').filter({ hasText: name })
  ).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => getActiveWorktreeId(orcaPage), { timeout: 20_000 }).not.toBe(siblingId)
  const deletedId = (await getActiveWorktreeId(orcaPage))!
  await createTerminalTabFromMenu(orcaPage)
  await waitForActiveTerminalManager(orcaPage, 30_000)
  await waitForPtyShellEcho(orcaPage, await waitForActivePanePtyId(orcaPage), 15_000)

  const row = orcaPage.locator(`[role="option"][data-worktree-id="${deletedId}"]`)
  await row.click({ button: 'right' })
  await orcaPage
    .getByRole('menuitem', { name: /^Delete/ })
    .first()
    .click()
  const dialog = orcaPage.getByRole('dialog').filter({ hasText: /Delete/ })
  await expect(dialog).toBeVisible()

  const recording = recordUntilRowGone(orcaPage, deletedId)
  await dialog
    .getByRole('button', { name: /^(Delete|Remove)/ })
    .last()
    .click()
  const timeline = await recording

  const firstAway = timeline.find((sample) => sample.active !== deletedId)
  expect(firstAway, 'selection never left the deleted workspace').toBeTruthy()
  expect(firstAway!.rowPresent, 'selection left only after the row was torn down').toBe(true)
  expect(firstAway!.active, 'a sibling workspace exists, so it should be selected').not.toBeNull()

  const selectedRows = orcaPage.locator('[role="option"][aria-current="page"]')
  await expect(selectedRows).toHaveCount(1)
  await expect(selectedRows).toHaveAttribute('data-worktree-id', firstAway!.active!)
})
