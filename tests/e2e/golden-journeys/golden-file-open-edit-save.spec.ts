import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import {
  activateGoldenWorktree,
  cleanupGoldenWorktree,
  createGoldenWorktree
} from './golden-source-control'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { execFileSync } from 'node:child_process'

const README_PATH = 'README.md'

test('@golden batches source-file annotations without changing tracked files', async ({
  orcaPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'file-annotations')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  await orcaPage.setViewportSize({ width: 1200, height: 800 })
  await waitForSessionReady(orcaPage)
  await activateGoldenWorktree(orcaPage, testRepoPath, fixture.worktreePath)

  const openSource = async (relativePath: string): Promise<void> => {
    await orcaPage.evaluate(
      ({ filePath, relativePath }) => {
        const state = window.__store!.getState()
        state.openFile({
          filePath,
          relativePath,
          worktreeId: state.activeWorktreeId!,
          language: relativePath.endsWith('.ts') ? 'typescript' : 'json',
          mode: 'edit'
        })
      },
      { filePath: path.join(fixture.worktreePath, relativePath), relativePath }
    )
    await expect(orcaPage.locator('.editor-header-path').first()).toContainText(relativePath)
    await expect(orcaPage.locator('.monaco-editor').first()).toBeVisible()
  }
  const addNote = async (body: string, selectText = true): Promise<void> => {
    await orcaPage.getByRole('textbox', { name: 'Editor content' }).focus()
    await orcaPage.keyboard.press('ControlOrMeta+Home')
    if (selectText) {
      await orcaPage.keyboard.press('Shift+End')
    }
    await orcaPage.keyboard.press('Shift+F1')
    const draft = orcaPage.getByPlaceholder('Add note for the AI', { exact: true })
    await draft.fill(body)
    await draft.press('Enter')
    await expect(draft).toHaveCount(0)
    await expect(orcaPage.locator('.orca-diff-comment-card')).toContainText(body)
  }

  await openSource('src/index.ts')
  await addNote('Check how callers handle missing input.', false)
  expect(
    await orcaPage.evaluate(() => {
      const state = window.__store!.getState()
      return state.getDiffComments(state.activeWorktreeId)[0]?.selectedText
    })
  ).toBe('export const hello = "world"')
  await openSource('package.json')
  await addNote('Document the supported runtime.')
  await orcaPage.getByRole('button', { name: '2 file notes', exact: true }).press('Enter')
  const stack = orcaPage.getByLabel('File review notes', { exact: true })
  await expect(stack).toContainText('src/index.ts')
  await expect(stack).toContainText('package.json')
  await expect(stack).toContainText('Check how callers handle missing input.')
  await expect(stack).toContainText('Document the supported runtime.')
  await stack
    .getByRole('listitem')
    .filter({ hasText: 'Check how callers handle missing input.' })
    .getByRole('button', { name: 'Open note on line 1' })
    .press('Enter')
  await expect(orcaPage.locator('.editor-header-path').first()).toContainText('src/index.ts')
  await expect(orcaPage.locator('.orca-diff-comment-card')).toContainText(
    'Check how callers handle missing input.'
  )

  await orcaPage.reload()
  await waitForSessionReady(orcaPage)
  await expect(orcaPage.getByRole('button', { name: '2 file notes', exact: true })).toBeVisible()
  expect(
    execFileSync('git', ['status', '--porcelain'], {
      cwd: fixture.worktreePath,
      encoding: 'utf8'
    })
  ).toBe('')
})

test('@golden opens, edits, saves, and reopens a tracked file', async ({
  orcaPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'file-save')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  const sentinel = `Golden file save ${Date.now()}`
  const readmePath = path.join(fixture.worktreePath, README_PATH)

  await waitForSessionReady(orcaPage)
  await activateGoldenWorktree(orcaPage, testRepoPath, fixture.worktreePath)
  await orcaPage.evaluate(() => {
    const state = window.__store?.getState()
    state?.setRightSidebarTab('source-control')
    state?.setRightSidebarOpen(true)
  })
  await orcaPage.getByRole('button', { name: 'Explorer' }).click()

  const explorer = orcaPage.locator('[data-orca-explorer-shell]')
  // Why: after save the row's full text is "README.md M" from the git badge.
  const readmeRow = explorer.locator('[data-file-explorer-row]').filter({
    has: orcaPage.getByText(README_PATH, { exact: true })
  })
  await expect(readmeRow).toBeVisible({ timeout: 10_000 })
  await readmeRow.click()

  await expect(orcaPage.locator('.editor-header-path').first()).toContainText(README_PATH, {
    timeout: 20_000
  })
  const editor = orcaPage.locator('.rich-markdown-editor')
  await expect(editor).toBeVisible({ timeout: 25_000 })
  await expect(editor).toContainText('Orca E2E Test Repo')
  await editor.click()
  await orcaPage.keyboard.press('ControlOrMeta+End')
  await orcaPage.keyboard.press('Enter')
  await orcaPage.keyboard.type(sentinel)
  await orcaPage.keyboard.press('ControlOrMeta+S')

  await expect.poll(() => readFileSync(readmePath, 'utf8'), { timeout: 10_000 }).toContain(sentinel)
  const readmeTab = orcaPage.locator('[data-tab-id]').filter({ hasText: README_PATH }).last()
  await readmeTab.getByRole('button', { name: 'Close tab' }).click()
  await expect(
    orcaPage.locator('.editor-header-path').filter({ hasText: README_PATH })
  ).toHaveCount(0)

  await readmeRow.click()
  await expect(orcaPage.locator('.rich-markdown-editor')).toContainText(sentinel, {
    timeout: 25_000
  })
  await expect(explorer).toBeVisible()
  await expect(readmeRow).toBeVisible()
  await expect(
    orcaPage.getByText(path.basename(testRepoPath), { exact: true }).first()
  ).toBeVisible()
})
