import type { SheetsReadView } from './google-files-types'
import { sheetTable, sheetTableHeader, sheetTableRow } from './sheets-a1'
import { fenceQuotedText, untrustedContent } from '../quoted-text-fence'

const LABEL = 'the spreadsheet'

const about = (view: SheetsReadView) =>
  [
    `Title: ${view.title}`,
    `Tabs: ${view.tabs.map((entry) => `${entry.title} (${entry.rows}×${entry.columns})`).join(', ')}`,
    `Cells: ${view.range}`,
    '',
    ''
  ].join('\n')

/** The uncapped content shared by the host's row budget and the CLI's display. */
export function sheetsReadContent(view: SheetsReadView): string {
  return [
    `${view.id} · ${view.link}`,
    untrustedContent(
      LABEL,
      about(view) + (view.values.length ? sheetTable(view.values, view.origin) : '(no values)')
    )
  ].join('\n')
}

const fenceCost = (text: string) => fenceQuotedText(text).length - text.length

/** A complete row prefix that fits the rendered answer. One oversized row is still returned. */
export function sheetsReadRowsInBudget(view: SheetsReadView, maxChars: number): number {
  const prefix = about(view)
  const outside = `${view.id} · ${view.link}\n`.length + untrustedContent(LABEL, prefix).length
  const initialFence = fenceCost(prefix)
  let fence = initialFence
  let width = 1
  let header = sheetTableHeader(width, view.origin.column)
  let tableSize = header.length
  let kept = 0
  for (const row of view.values) {
    const nextWidth = Math.max(width, row.length)
    const nextHeader =
      nextWidth === width ? header : sheetTableHeader(nextWidth, view.origin.column)
    const rendered = sheetTableRow(row, view.origin.row + kept, nextWidth)
    // A wider row adds an empty cell separator to each earlier row for every new column.
    const nextSize =
      tableSize +
      nextHeader.length -
      header.length +
      kept * (nextWidth - width) * 3 +
      1 +
      rendered.length
    const nextFence = Math.max(fence, fenceCost(rendered))
    if (outside + nextSize + nextFence - initialFence > maxChars && kept > 0) {
      break
    }
    tableSize = nextSize
    header = nextHeader
    width = nextWidth
    fence = nextFence
    kept++
  }
  return kept
}
