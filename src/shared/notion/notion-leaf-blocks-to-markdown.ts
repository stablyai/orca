import {
  escapeInlineMarkdown,
  escapeMarkdownLineStart,
  normalizeNotionText,
  toSafeMarkdownUrl
} from './notion-markdown-escape'
import { asRecord, notionPlainText, notionRichTextToMarkdown } from './notion-rich-text-to-markdown'

export function toFencedCode(code: string, language: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}\n${code}\n${fence}`
}

export function codeBlockToMarkdown(payload: Record<string, unknown>): string {
  const language = normalizeNotionText(payload.language).toLowerCase()
  const fenced = toFencedCode(
    notionPlainText(payload.rich_text),
    /^[a-z0-9+#.-]+$/.test(language) ? language : ''
  )
  const caption = notionRichTextToMarkdown(payload.caption)
  return caption ? `${fenced}\n\n${caption}` : fenced
}

function plainLabel(value: unknown): string {
  return escapeInlineMarkdown(normalizeNotionText(value).replace(/\s+/g, ' ').trim())
}

/** Images, files and embeds become links, so nothing is fetched just by showing the page. */
export function linkBlockToMarkdown(kind: string, payload: Record<string, unknown>): string {
  const url = toSafeMarkdownUrl(
    payload.url ?? asRecord(payload.file).url ?? asRecord(payload.external).url
  )
  const label =
    notionRichTextToMarkdown(payload.caption, { singleLine: true, noLinks: true }) ||
    plainLabel(payload.name)
  const text = label ? `${kind}: ${label}` : kind
  return url ? `[${text}](${url})` : `${text} (link unavailable)`
}

export function titleBlockToMarkdown(kind: string, payload: Record<string, unknown>): string {
  const title = plainLabel(payload.title)
  return title ? `${kind}: ${title}` : kind
}

export function tableToMarkdown(payload: Record<string, unknown>, rows: unknown[]): string {
  const cells = rows.map((row) => {
    const rowCells = asRecord(asRecord(row).table_row).cells
    return (Array.isArray(rowCells) ? rowCells : []).map((cell) =>
      notionRichTextToMarkdown(cell, { singleLine: true, inTable: true })
    )
  })
  const width = Math.max(0, ...cells.map((row) => row.length))
  if (width === 0) {
    return ''
  }
  // Why: GFM tables require a header row, so headerless Notion tables get an empty one.
  const header = payload.has_column_header === true ? cells.shift()! : []
  const line = (row: string[]): string =>
    `| ${Array.from({ length: width }, (_, index) => row[index] ?? '').join(' | ')} |`
  return [line(header), line(Array<string>(width).fill('---')), ...cells.map(line)].join('\n')
}

export function unsupportedBlockToMarkdown(type: unknown): string {
  const name = escapeMarkdownLineStart(plainLabel(type)).slice(0, 60)
  // Why: slicing can strand a lone escape backslash.
  return `*Unsupported Notion block: ${name.replace(/\\+$/, '') || 'unknown'}*`
}
