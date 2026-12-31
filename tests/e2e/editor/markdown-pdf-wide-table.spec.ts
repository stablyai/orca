import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { pdfText } from '../../../src/main/google/pdf/google-pdf-text'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// The reader requires the trailing slash.
const CHARACTER_MAPS = `${path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'cmaps')}${path.sep}`

function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

// Printing drops whatever is past the page edge, so a cut column is missing from the PDF's text.
test('exports every column of a Markdown table wider than the page', async ({
  electronApp,
  orcaPage,
  testRepoPath
}, testInfo) => {
  const header = ['Region', ...MONTHS, 'Total']
  const totals = { North: '7,000,001', South: '8,000,002', West: '9,000,003' }
  writeFileSync(
    path.join(testRepoPath, 'sales.md'),
    [
      '# Sales',
      '',
      row(header),
      row(header.map(() => '---')),
      ...Object.entries(totals).map(([region, total]) =>
        row([region, ...MONTHS.map(() => '1,234,567'), total])
      )
    ].join('\n')
  )
  const pdfPath = testInfo.outputPath('sales.pdf')
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, pdfPath)

  await waitForSessionReady(orcaPage)
  await orcaPage.evaluate(() => {
    const state = window.__store!.getState()
    const worktree = Object.values(state.worktreesByRepo)
      .flat()
      .find((entry) => entry.id === state.activeWorktreeId)!
    state.openFile({
      filePath: `${worktree.path}/sales.md`,
      relativePath: 'sales.md',
      worktreeId: worktree.id,
      language: 'markdown',
      mode: 'edit'
    })
  })
  await expect(orcaPage.locator('.rich-markdown-editor')).toContainText(totals.West, {
    timeout: 25_000
  })
  await orcaPage.locator('[data-editor-actions-trigger]').click()
  await orcaPage.getByRole('menuitem', { name: 'Export as PDF' }).click()
  await expect.poll(() => existsSync(pdfPath), { timeout: 30_000 }).toBe(true)

  const { text } = await pdfText(new Uint8Array(readFileSync(pdfPath)), CHARACTER_MAPS)
  for (const cell of ['Total', ...Object.values(totals)]) {
    expect(text).toContain(cell)
  }
})
