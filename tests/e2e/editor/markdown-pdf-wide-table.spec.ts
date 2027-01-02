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

const TOTALS = ['7,000,001', '8,000,002', '9,000,003']

function salesTable(months: string[]): string {
  const header = ['Region', ...months, 'Total']
  return [
    row(header),
    row(header.map(() => '---')),
    ...TOTALS.map((total) => row(['North', ...months.map(() => '1,234,567'), total]))
  ].join('\n')
}

// Printing drops whatever is past the page edge, so a cut column is missing from the PDF's text.
// Right to left, what is too wide sticks out on the left, and shrinking the page does not bring it back.
for (const { name, markdown, preview } of [
  { name: 'a Markdown table wider than the page', markdown: salesTable(MONTHS), preview: false },
  {
    name: 'a right-to-left table with 30 columns',
    markdown: `<div dir="rtl">\n\n${salesTable([...MONTHS, ...MONTHS, ...MONTHS.slice(0, 4)])}\n\n</div>`,
    preview: true
  }
]) {
  test(`exports every column of ${name}`, async ({
    electronApp,
    orcaPage,
    testRepoPath
  }, testInfo) => {
    writeFileSync(path.join(testRepoPath, 'sales.md'), markdown)
    const pdfPath = testInfo.outputPath('sales.pdf')
    await electronApp.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, pdfPath)

    await waitForSessionReady(orcaPage)
    await orcaPage.evaluate((openPreview) => {
      const state = window.__store!.getState()
      const worktree = Object.values(state.worktreesByRepo)
        .flat()
        .find((entry) => entry.id === state.activeWorktreeId)!
      const file = {
        filePath: `${worktree.path}/sales.md`,
        relativePath: 'sales.md',
        worktreeId: worktree.id,
        language: 'markdown'
      }
      if (openPreview) {
        state.openMarkdownPreview(file)
      } else {
        state.openFile({ ...file, mode: 'edit' })
      }
    }, preview)
    await expect(
      orcaPage.locator(preview ? '.markdown-body' : '.rich-markdown-editor')
    ).toContainText(TOTALS[2], { timeout: 25_000 })
    await orcaPage.locator('[data-editor-actions-trigger]').click()
    await orcaPage.getByRole('menuitem', { name: 'Export as PDF' }).click()
    await expect.poll(() => existsSync(pdfPath), { timeout: 30_000 }).toBe(true)

    const { text } = await pdfText(new Uint8Array(readFileSync(pdfPath)), CHARACTER_MAPS)
    for (const cell of ['Total', ...TOTALS]) {
      expect(text).toContain(cell)
    }
  })
}
