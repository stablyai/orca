import { realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import {
  cleanupGoldenWorktree,
  createGoldenWorktree,
  GOLDEN_ADDED_LINE,
  GOLDEN_CHANGED_PATH,
  GOLDEN_REMOVED_LINE,
  openGoldenSourceControl,
  seedGoldenSourceEdit
} from './golden-source-control'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

test('@golden opens an unstaged file diff from Source Control', async ({
  orcaPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'open-diff')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  seedGoldenSourceEdit(fixture.worktreePath)

  await waitForSessionReady(orcaPage)
  await openGoldenSourceControl(orcaPage, testRepoPath, fixture)

  const changedFile = orcaPage
    .locator('[data-testid="source-control-entry"]')
    .filter({ hasText: path.basename(GOLDEN_CHANGED_PATH) })
  await expect(changedFile).toBeVisible({ timeout: 15_000 })
  await changedFile.click()

  await expect(orcaPage.locator('.monaco-diff-editor')).toBeVisible({ timeout: 20_000 })
  await expect(
    orcaPage
      .locator('.original-in-monaco-diff-editor .view-line')
      .filter({ hasText: GOLDEN_REMOVED_LINE })
  ).toBeVisible()
  await expect(
    orcaPage
      .locator('.modified-in-monaco-diff-editor .view-line')
      .filter({ hasText: GOLDEN_ADDED_LINE })
  ).toBeVisible()
  await expect(orcaPage.locator('.editor-header-path').first()).toHaveAttribute(
    'title',
    `${realpathSync(path.join(fixture.worktreePath, GOLDEN_CHANGED_PATH)).replaceAll('\\', '/')} (diff)`
  )

  const probe = orcaPage.getByRole('button', { name: /Source Control/ })
  await probe.focus()
  await expect(probe).toBeFocused()
})

test('@golden keeps the sticky file filter in place while collapsing a section', async ({
  orcaPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'filter-collapse')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  for (const file of ['color', 'font', 'layout', 'spacing', 'theme']) {
    writeFileSync(
      path.join(fixture.worktreePath, `settings-${file}.ts`),
      'export const value = 1\n'
    )
  }
  await orcaPage.setViewportSize({ width: 1000, height: 720 })
  await waitForSessionReady(orcaPage)
  await openGoldenSourceControl(orcaPage, testRepoPath, fixture)
  await orcaPage.getByTestId('source-control-filter-toggle').click()
  const input = orcaPage.getByTestId('source-control-filter-input')
  await input.fill('settings-')

  const header = orcaPage.locator('[data-file-list-header]')
  const expanded = orcaPage.getByRole('button', { name: /^Changes\b/i, expanded: true })
  const collapsed = orcaPage.getByRole('button', { name: /^Changes\b/i, expanded: false })
  await expect(expanded).toBeVisible()
  // Wait for the scroll event so the hook has observed the stuck position before the click.
  const scrollTo = (fraction: number) =>
    header.evaluate(
      (node, ratio) =>
        new Promise<void>((resolve) => {
          const scroller = node.parentElement!
          const top = Math.round((scroller.scrollHeight - scroller.clientHeight) * ratio)
          if (scroller.scrollTop === top) {
            resolve()
          } else {
            scroller.addEventListener('scroll', () => resolve(), { once: true })
            scroller.scrollTop = top
          }
        }),
      fraction
    )
  await scrollTo(1)
  const headerTop = (await header.boundingBox())!.y
  await expanded.click()
  await expect(collapsed).toBeVisible()
  await expect(input).toHaveValue('settings-')
  await expect.poll(async () => (await header.boundingBox())!.y).toBe(headerTop)

  await collapsed.click()
  await scrollTo(0.5)
  const unpinnedTop = (await header.boundingBox())!.y
  expect(unpinnedTop).toBeGreaterThan(headerTop)
  await expanded.click()
  await expect(collapsed).toBeVisible()
  await expect.poll(async () => (await header.boundingBox())!.y).toBe(unpinnedTop)
})
