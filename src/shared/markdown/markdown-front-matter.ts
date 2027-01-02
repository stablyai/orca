import type { EditorLineEnding } from '../editor/saving/editor-end-of-line'

const FRONT_MATTER_RE = /^\uFEFF?(---|\+\+\+)[ \t]*\r?\n(?:[\s\S]*?\r?\n)??\1[ \t]*(?:\r?\n|$)/

export type FrontMatter = {
  /** Raw front matter including delimiters and any trailing newline. */
  raw: string
  body: string
}

/** A leading --- (YAML) or +++ (TOML) block, split from the body after it. */
export function extractFrontMatter(content: string): FrontMatter | null {
  const match = content.match(FRONT_MATTER_RE)
  if (!match) {
    return null
  }

  const raw = match[0]
  const body = content.slice(raw.length)

  return { raw, body }
}

/** Two body delimiters around ordinary text must not reopen as read-only metadata. */
export function keepDelimitersInBody(body: string): string {
  if (!extractFrontMatter(body)) {
    return body
  }
  return body.startsWith('---') ? `***${body.slice(3)}` : `&#43;${body.slice(1)}`
}

export function prependFrontMatter(raw: string, body: string): string {
  // Preserve raw block spacing; separate a body only when the delimiter lacks a newline, so saves never add one at EOF.
  const normalizedRaw =
    !raw || !body || raw.endsWith('\n') ? raw : `${raw}${frontMatterLineEnding(raw)}`
  return `${normalizedRaw}${body}`
}

export function frontMatterLineEnding(raw: string): EditorLineEnding {
  return /^[^\n]*\r\n/.test(raw) ? '\r\n' : '\n'
}
