import {
  escapeInlineMarkdown,
  escapeMarkdownLineStart,
  escapeTextWithBareLinks,
  normalizeNotionText,
  toSafeMarkdownUrl
} from './notion-markdown-escape'

type TextRun = {
  text: string
  url: string | null
  code: boolean
  bold: boolean
  italic: boolean
  strikethrough: boolean
}

export type NotionRichTextOptions = {
  /** Keeps the result on one line (headings, table cells, link labels). */
  singleLine?: boolean
  inTable?: boolean
  /** For text that already sits inside a link label. */
  noLinks?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function toRun(item: unknown): TextRun {
  const source = asRecord(item)
  const annotations = asRecord(source.annotations)
  const equation = source.type === 'equation'
  const text = equation
    ? asRecord(source.equation).expression
    : (source.plain_text ?? asRecord(source.text).content)
  return {
    text: normalizeNotionText(text),
    url: toSafeMarkdownUrl(source.href ?? asRecord(asRecord(source.text).link).url),
    code: equation || annotations.code === true,
    bold: annotations.bold === true,
    italic: annotations.italic === true,
    strikethrough: annotations.strikethrough === true
  }
}

function hasSameStyle(a: TextRun, b: TextRun): boolean {
  return (
    a.url === b.url &&
    a.code === b.code &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough
  )
}

export function toCodeSpan(text: string): string {
  const used = new Set((text.match(/`+/g) ?? []).map((run) => run.length))
  let length = 1
  while (used.has(length)) {
    length += 1
  }
  const fence = '`'.repeat(length)
  const pad = /^[` ]|[` ]$/.test(text) ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

function renderRun(run: TextRun, options: NotionRichTextOptions): string {
  // Why: emphasis markers only bind to non-space text, on a single line.
  return run.text
    .split('\n')
    .map((line) => {
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(line)!
      if (!core) {
        return line
      }
      // Why: GFM splits table cells on pipes even inside code, so `\|` cannot be expressed there.
      const asCode = run.code && !(options.inTable && core.includes('\\|'))
      const url = options.noLinks ? null : run.url
      const escape = url || options.noLinks ? escapeInlineMarkdown : escapeTextWithBareLinks
      let out = asCode ? toCodeSpan(core) : escape(core)
      if (asCode && options.inTable) {
        out = out.replaceAll('|', '\\|')
      }
      if (run.italic) {
        out = `*${out}*`
      }
      if (run.bold) {
        out = `**${out}**`
      }
      if (run.strikethrough) {
        out = `~~${out}~~`
      }
      if (url) {
        out = `[${out}](${url})`
      }
      return `${lead}${out}${trail}`
    })
    .join('\n')
}

/** Notion rich text array to inline markdown; page text can never add markdown or HTML structure. */
export function notionRichTextToMarkdown(
  richText: unknown,
  options: NotionRichTextOptions = {}
): string {
  const runs: TextRun[] = []
  for (const run of Array.isArray(richText) ? richText.map(toRun) : []) {
    const previous = runs.at(-1)
    if (previous && hasSameStyle(previous, run)) {
      previous.text += run.text
    } else {
      runs.push(run)
    }
  }
  const lines = runs
    .map((run) => renderRun(run, options))
    .join('')
    .trim()
    .split('\n')
    .map(escapeMarkdownLineStart)
  if (options.singleLine) {
    return lines.filter(Boolean).join(' ')
  }
  // Why: a trailing backslash is a hard break, keeping Notion's soft line breaks visible.
  return lines.join('\\\n')
}

/** Unformatted text of a rich text array, for code blocks. */
export function notionPlainText(richText: unknown): string {
  return Array.isArray(richText) ? richText.map((item) => toRun(item).text).join('') : ''
}
