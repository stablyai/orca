/** Regression fixtures for manual split rendering, switching and WebGL recovery. */
import type { getActiveWorktreeId } from '../../desktop/renderer-probes/store'
import './terminal'

type TestPage = Parameters<typeof getActiveWorktreeId>[0]

export async function removeWorktreeViaStore(page: TestPage, worktreeId: string): Promise<void> {
  await page.evaluate(async (id) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Worktree cleanup requires the app store')
    }
    const worktree = state.getKnownWorktreeById(id)
    if (!worktree) {
      return
    }
    const result = await state.removeWorktree(
      { id, executionHostId: worktree.hostId ?? null, checkoutId: worktree.checkoutId ?? null },
      true
    )
    if (!result.ok) {
      throw new Error(`Worktree cleanup failed: ${result.error}`)
    }
  }, worktreeId)
}
