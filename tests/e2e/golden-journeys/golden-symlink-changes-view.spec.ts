import { execFileSync } from 'node:child_process'
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import {
  activateGoldenWorktree,
  cleanupGoldenWorktree,
  createGoldenWorktree
} from './golden-source-control'
import { openFileExplorer } from '../editor/file-explorer/file-explorer'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

const TARGET_TEXT = 'First rule\nSecond rule\n'

test.skip(process.platform === 'win32', 'Creating a symlink needs extra privileges on Windows')

test('@golden Changes view of a symlink never writes to the file it points to', async ({
  orcaPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'symlink-changes')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  const targetPath = path.join(fixture.worktreePath, 'guide.txt')
  writeFileSync(targetPath, TARGET_TEXT)
  symlinkSync('guide.txt', path.join(fixture.worktreePath, 'rules.txt'))
  execFileSync('git', ['add', '-A'], { cwd: fixture.worktreePath })
  execFileSync('git', ['commit', '-qm', 'Add a linked guide'], { cwd: fixture.worktreePath })

  await waitForSessionReady(orcaPage)
  await activateGoldenWorktree(orcaPage, testRepoPath, fixture.worktreePath)
  await openFileExplorer(orcaPage)
  await orcaPage
    .locator('[data-file-explorer-row]')
    .filter({ has: orcaPage.getByText('rules.txt', { exact: true }) })
    .click()
  await orcaPage.getByRole('radio', { name: 'Changes' }).click()

  const modified = orcaPage.locator('.modified-in-monaco-diff-editor .view-line')
  await expect(modified.first()).toBeVisible({ timeout: 20_000 })
  // The first line can be the inline copy of the deleted side, which ignores typing.
  await modified.last().click()
  await orcaPage.keyboard.type('typed ')
  await orcaPage.keyboard.press('ControlOrMeta+S')

  expect(readFileSync(targetPath, 'utf8')).toBe(TARGET_TEXT)
  await expect(modified).toHaveText(['guide.txt'])
})
