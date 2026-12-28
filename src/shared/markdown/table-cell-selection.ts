import { serializeVisibleRangeText } from './markdown-math-selection'

/** On a table while a rectangle of its cells is selected, and on each cell in that rectangle. */
export const TABLE_WITH_SELECTED_CELLS = 'data-table-cells-selected'
export const SELECTED_TABLE_CELL = 'data-table-cell-selected'

type CellBox = { top: number; left: number; bottom: number; right: number }

/** Where each cell sits, by row and column, counting every slot a merged cell covers. */
function tableCellBoxes(table: HTMLTableElement): Map<HTMLTableCellElement, CellBox> {
  const rows = [...table.rows]
  const taken: boolean[][] = rows.map(() => [])
  const boxes = new Map<HTMLTableCellElement, CellBox>()
  rows.forEach((row, top) => {
    // A row span ends with its thead or tbody, and `rowspan="0"` runs that far.
    const section = row.parentElement
    const rowCount = section instanceof HTMLTableSectionElement ? section.rows.length : rows.length
    const last = top - row.sectionRowIndex + rowCount - 1
    let left = 0
    for (const cell of row.cells) {
      while (taken[top][left]) {
        left += 1
      }
      const right = left + cell.colSpan - 1
      const bottom = Math.min(last, top + (cell.rowSpan || rows.length) - 1)
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          taken[y][x] = true
        }
      }
      boxes.set(cell, { top, left, bottom, right })
      left = right + 1
    }
  })
  return boxes
}

function union(a: CellBox, b: CellBox): CellBox {
  return {
    top: Math.min(a.top, b.top),
    left: Math.min(a.left, b.left),
    bottom: Math.max(a.bottom, b.bottom),
    right: Math.max(a.right, b.right)
  }
}

/** The cells of the smallest rectangle that holds both cells and cuts through no merged one. */
export function tableCellsBetween(
  table: HTMLTableElement,
  from: HTMLTableCellElement,
  to: HTMLTableCellElement
): HTMLTableCellElement[] {
  const boxes = tableCellBoxes(table)
  const start = boxes.get(from)
  const end = boxes.get(to)
  if (!start || !end) {
    return []
  }
  let area = union(start, end)
  let cells: HTMLTableCellElement[] = []
  for (let found = -1; found !== cells.length;) {
    found = cells.length
    cells = []
    for (const [cell, box] of boxes) {
      if (
        box.top <= area.bottom &&
        box.bottom >= area.top &&
        box.left <= area.right &&
        box.right >= area.left
      ) {
        cells.push(cell)
        area = union(area, box)
      }
    }
  }
  return cells
}

type CopiedCell = { text: string; cell?: HTMLTableCellElement }

/** The selected cells by row, a merged cell in its first slot; null without a cell selection. */
function selectedCellRows(selection: Selection | null): CopiedCell[][] | null {
  const cells = selectedTableCells(selection)
  const table = cells?.[0]?.closest('table')
  if (!cells || !table) {
    return null
  }
  const boxes = tableCellBoxes(table)
  const placed = cells.flatMap((cell) => {
    const box = boxes.get(cell)
    return box ? [{ cell, box }] : []
  })
  const area = placed.map(({ box }) => box).reduce(union)
  const rows = Array.from({ length: area.bottom - area.top + 1 }, () =>
    Array.from({ length: area.right - area.left + 1 }, (): CopiedCell => ({ text: '' }))
  )
  for (const { cell, box } of placed) {
    const range = cell.ownerDocument.createRange()
    range.selectNodeContents(cell)
    const text = serializeVisibleRangeText(range, cell)
      .replace(/\u00a0/g, ' ')
      .trim()
    rows[box.top - area.top][box.left - area.left] = { text, cell }
  }
  return rows
}

export function selectedTableCells(selection: Selection | null): HTMLTableCellElement[] | null {
  if (!selection || selection.isCollapsed) {
    return null
  }
  const node = selection.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  const table = element?.closest(`table[${TABLE_WITH_SELECTED_CELLS}]`)
  // A page opened over the chat hides the table but keeps its selection.
  return table?.checkVisibility()
    ? [...table.querySelectorAll<HTMLTableCellElement>(`[${SELECTED_TABLE_CELL}]`)]
    : null
}

/** Tab-separated, quoting only a cell whose own tab, line break or leading quote would split it. */
function plainText(rows: readonly CopiedCell[][], rowBreak = '\n'): string {
  return rows
    .map((row) =>
      row
        .map(({ text }) => (/[\t\r\n]|^"/.test(text) ? `"${text.replaceAll('"', '""')}"` : text))
        .join('\t')
    )
    .join(rowBreak)
}

const FULL_DATE = /^\d{4}([-/])\d{1,2}\1\d{1,2}$|^\d{1,2}\/\d{1,2}\/\d{4}$/
// Leading zeros, 12 or more digits, `12E5`, `12E-5`, `3/4`, `(12)`, and anything read as a formula.
// `1.2E+5` stays a number: it is more likely a measurement than a code.
const EXCEL_CHANGES =
  /^[+-]?0\d[\d.]*$|^[+-]?\d{12,}$|^\d+e[+-]?\d+$|^\d+(?:[-/]\d+)+$|^\([\d.,]+\)$|^=|^[@+-](?![\d.,]+%?$)/i

// `SEP2`, `DEC-12` and `1-MAR` are dates to Excel; a word such as `Mark 2` was text anyway.
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
const MONTH_CODE = new RegExp(`^(?:${MONTH}[-/ ]?\\d+|\\d+[-/ ]?${MONTH})$`, 'i')

/** Whether Excel would show another value for `text` than the table does. */
function changesInExcel(text: string): boolean {
  const digits = /^[+-]?[\d.,]+$/.test(text) ? text.replace(/\D/g, '').length : 0
  const changes = EXCEL_CHANGES.test(text) || MONTH_CODE.test(text)
  return digits > 15 || (changes && !FULL_DATE.test(text))
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  // Excel starts a new row at a plain <br>.
  '\n': '<br style="mso-data-placement:same-cell">'
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"\n]/g, (char) => HTML_ESCAPES[char])
}

function htmlCell({ text, cell }: CopiedCell): string {
  const tag = cell?.tagName === 'TH' ? 'th' : 'td'
  const asText = changesInExcel(text) ? ` style="mso-number-format:'\\@'"` : ''
  // A cell that is one web link stays a link; a spreadsheet cell holds no more than one.
  const link = cell?.querySelector<HTMLAnchorElement>('a[href]')
  const isLink = link?.textContent.trim() === text && /^https?:$/.test(link.protocol)
  const content = isLink
    ? `<a href="${escapeHtml(link.href)}">${escapeHtml(text)}</a>`
    : escapeHtml(text)
  return `<${tag}${asText}>${content}</${tag}>`
}

function htmlTable(rows: readonly CopiedCell[][]): string {
  const body = rows.map((row) => `<tr>${row.map(htmlCell).join('')}</tr>`)
  return `<table><tbody>${body.join('')}</tbody></table>`
}

/** The selected cells as copied; null when `selection` is not a cell selection. */
export function selectedTableCellsText(selection: Selection | null): string | null {
  const rows = selectedCellRows(selection)
  return rows && plainText(rows)
}

/** Copies the selected cells for text editors and spreadsheets; without any, the browser copies. */
export function copySelectedTableCells(event: {
  clipboardData: DataTransfer | null
  preventDefault(): void
}): void {
  const rows = selectedCellRows(document.getSelection())
  if (!rows || !event.clipboardData) {
    return
  }
  // As the browser's own copy does there.
  const rowBreak = navigator.userAgent.includes('Windows') ? '\r\n' : '\n'
  event.clipboardData.setData('text/plain', plainText(rows, rowBreak))
  event.clipboardData.setData('text/html', htmlTable(rows))
  event.preventDefault()
}
