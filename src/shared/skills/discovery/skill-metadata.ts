import { CST } from 'yaml'
import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '../../markdown/markdown-fence-scanner'
import { normalizeEol } from '../../text/normalize-eol'
import { ownRetainedString } from '../../text/own-retained-string'
import type { SkillFrontmatterSummary } from './skills'

type FrontmatterValue = string | string[]

// Captures the optional indentation indicator, which YAML allows before or after the chomping one.
const BLOCK_SCALAR_HEADER = /^[|>](?:([1-9])[+-]?|[+-]([1-9])?)?(?:\s+#.*)?$/
const NESTED_MAPPING_KEY = /^(['"]?)([A-Za-z0-9_-]+)\1:(?:\s|$)/
const DOUBLE_QUOTED_SCALAR = /^"((?:[^"\\]|\\[\s\S])*)"(?:\s+#[\s\S]*)?$/
const SINGLE_QUOTED_SCALAR = /^'((?:[^']|'')*)'(?:\s+#[\s\S]*)?$/
// Match a quoted-scalar line up to its closing quote; a trailing `\` escapes the line break.
const DOUBLE_QUOTE_CLOSE = /^(?:[^"\\]|\\[\s\S])*"/
const SINGLE_QUOTE_CLOSE = /^(?:[^']|'')*'(?!')/

// YAML line folding over trimmed lines: a single break becomes a space, each blank line a newline.
const foldLines = (text: string): string =>
  text.replace(/\n(\n*)/g, (_, blankLines: string) => blankLines || ' ')

const unescapeMalformedDoubleQuoted = (inner: string): string =>
  foldLines(inner).replace(/\\(["\\])/g, '$1')

// yaml decodes YAML 1.2 escapes (PyYAML writes \xE9 / \u2014) and folds escaped line breaks;
// the first escape yaml rejects throws and falls back to the lenient path.
function decodeDoubleQuoted(inner: string): string {
  try {
    return CST.resolveAsScalar({
      type: 'double-quoted-scalar',
      offset: 0,
      indent: 0,
      source: `"${inner}"`
    }).value
  } catch {
    return unescapeMalformedDoubleQuoted(inner)
  }
}

const unescapeSingleQuoted = (inner: string): string => foldLines(inner).replace(/''/g, "'")

function stripQuotePair(value: string): string {
  const trimmed = value.trim()
  const doubleQuoted = DOUBLE_QUOTED_SCALAR.exec(trimmed)
  if (doubleQuoted) {
    return decodeDoubleQuoted(doubleQuoted[1])
  }
  const singleQuoted = SINGLE_QUOTED_SCALAR.exec(trimmed)
  if (singleQuoted) {
    return unescapeSingleQuoted(singleQuoted[1])
  }
  // Malformed quoting (e.g. 'Don't do this') keeps the lenient outer-quote strip.
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return unescapeMalformedDoubleQuoted(trimmed.slice(1, -1))
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return unescapeSingleQuoted(trimmed.slice(1, -1))
  }
  return foldLines(trimmed)
}

function parseYamlFrontmatter(raw: string): Record<string, FrontmatterValue> {
  const lines = normalizeEol(raw).split('\n')
  const data: Record<string, FrontmatterValue> = {}
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const match = /^(['"]?)([A-Za-z0-9_-]+)\1:\s*(.*)$/.exec(line)
    if (!match) {
      index += 1
      continue
    }

    const key = match[2]
    let value = match[3].trim()
    if (value === '' || value.startsWith('#')) {
      const items: string[] = []
      index += 1
      // YAML allows blank and comment lines between a key and its next-line value.
      while (index < lines.length && /^\s*(?:#.*)?$/.test(lines[index])) {
        index += 1
      }
      while (index < lines.length) {
        // A sequence dash needs whitespace or end of line after it, so `--flag` stays a scalar.
        const itemMatch = /^\s*-(?:\s(.*))?$/.exec(lines[index])
        if (!itemMatch) {
          break
        }
        items.push(stripQuotePair(itemMatch[1] ?? ''))
        index += 1
      }
      if (items.length > 0) {
        data[key] = items
        continue
      }
      if (
        index >= lines.length ||
        !/^\s/.test(lines[index]) ||
        NESTED_MAPPING_KEY.test(lines[index].trim())
      ) {
        data[key] = ''
        continue
      }
      value = lines[index].trim()
    }

    const blockHeader = BLOCK_SCALAR_HEADER.exec(value)
    if (blockHeader) {
      const block: string[] = []
      // YAML takes the body indent from the indicator, else from the first non-blank line. The body
      // ends at a column-0 line or a less-indented comment; other less-indented lines are
      // invalid YAML and stay in the body so a mistyped indent never empties the description.
      let bodyIndent = Number(blockHeader[1] ?? blockHeader[2] ?? 0)
      index += 1
      while (index < lines.length) {
        const indent = lines[index].search(/\S/)
        if (indent !== -1) {
          bodyIndent ||= indent
          if (indent === 0 || (indent < bodyIndent && lines[index][indent] === '#')) {
            break
          }
        }
        block.push(lines[index])
        index += 1
      }
      data[key] = block.join(' ').replace(/\s+/g, ' ').trim()
      continue
    }

    const quote = value[0] === '"' || value[0] === "'" ? value[0] : null
    const quoteClose = quote === '"' ? DOUBLE_QUOTE_CLOSE : SINGLE_QUOTE_CLOSE
    let quoteOpen = quote !== null && !quoteClose.test(value.slice(1))
    const folded: string[] = []
    let segment: string | null = value
    // YAML folds a scalar's more-indented continuation lines and keeps inner blank lines; a plain
    // scalar ends at a ' #' comment, while an open quoted scalar takes '#'-leading lines too.
    // Breaks stay in so stripQuotePair can fold them and yaml can tell escaped ones apart.
    while (segment !== null) {
      const commentStart = quote === null ? segment.search(/\s#/) : -1
      folded.push(commentStart === -1 ? segment : segment.slice(0, commentStart))
      const blankStart = index + 1
      index = blankStart
      // A closed quoted scalar ends at a blank line; only plain and open quoted ones span it.
      while ((quote === null || quoteOpen) && index < lines.length && lines[index].trim() === '') {
        index += 1
      }
      const next = lines[index] ?? ''
      segment = null
      if (commentStart === -1 && (quoteOpen ? /^\s/ : /^\s+[^\s#]/).test(next)) {
        segment = '\n'.repeat(index - blankStart) + next.trim()
        quoteOpen &&= !quoteClose.test(next.trim())
      }
    }
    data[key] = stripQuotePair(folded.join('\n'))
  }
  return data
}

const HEADING_LINE = /^#\s+(.+)$/

type BodyFallbacks = { heading: string | null; paragraph: string | null }

/** Reads the first heading and paragraph outside fenced code in one pass that stops once each
 *  requested one is found. */
function readBodyFallbacks(
  body: string,
  wantsHeading: boolean,
  wantsParagraph: boolean
): BodyFallbacks {
  const fence = createMarkdownFenceTracker()
  const paragraph: string[] = []
  let heading: string | null = null
  let paragraphDone = !wantsParagraph
  let lineStart = 0
  while (!paragraphDone || (wantsHeading && heading === null)) {
    const lineEnd = findMarkdownLineEnd(body, lineStart)
    const fenced = fence.consumeRange(body, lineStart, lineEnd) || fence.insideFence
    if (wantsHeading && heading === null && !fenced && body[lineStart] === '#') {
      heading = HEADING_LINE.exec(body.slice(lineStart, lineEnd))?.[1].trim() || null
    }
    if (!paragraphDone) {
      const trimmed = fenced ? '' : body.slice(lineStart, lineEnd).trim()
      // Fence lines the tracker ignores (list-nested, 4+ spaces) still end the paragraph.
      if (
        !trimmed ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('```') ||
        trimmed.startsWith('~~~')
      ) {
        paragraphDone = paragraph.length > 0
      } else {
        paragraph.push(trimmed)
        paragraphDone = paragraph.join(' ').length > 240
      }
    }
    if (lineEnd >= body.length) {
      break
    }
    lineStart = skipMarkdownLineBreak(body, lineEnd)
  }
  return { heading, paragraph: paragraph.length > 0 ? paragraph.join(' ') : null }
}

export function summarizeSkillMarkdown(markdown: string): SkillFrontmatterSummary {
  const normalized = markdown.replace(/^\uFEFF/, '')
  const frontmatterMatch = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(normalized)
  const body = frontmatterMatch ? normalized.slice(frontmatterMatch[0].length) : normalized
  const frontmatter = frontmatterMatch ? parseYamlFrontmatter(frontmatterMatch[1]) : {}
  const nameValue = frontmatter.name
  const descriptionValue = frontmatter.description
  const declaredName = typeof nameValue === 'string' && nameValue.trim() ? nameValue.trim() : null
  const declaredDescription =
    typeof descriptionValue === 'string' && descriptionValue.trim() ? descriptionValue.trim() : null
  const fallback = readBodyFallbacks(body, !declaredName, !declaredDescription)
  const name = declaredName ?? fallback.heading
  const description = declaredDescription ?? fallback.paragraph
  // Cached summaries must not pin the decoded SKILL.md they were sliced from.
  return {
    name: name ? ownRetainedString(name) : null,
    ...(fallback.heading ? { nameFromHeading: true as const } : {}),
    description: description ? ownRetainedString(description) : null
  }
}

/** The name, description, and optional manual-only flag a SKILL.md declares in frontmatter; null
 *  when name or description is missing, so arbitrary text never stands in for them. */
export function declaredSkillMetadata(
  markdown: string
): { name: string; description: string; manualOnly?: true } | null {
  const match = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(markdown.replace(/^\uFEFF/, ''))
  if (!match) {
    return null
  }
  const frontmatter = parseYamlFrontmatter(match[1])
  const { name, description } = frontmatter
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof description !== 'string' ||
    !description.trim()
  ) {
    return null
  }
  const disableModelInvocation = frontmatter['disable-model-invocation']
  const manualOnly =
    typeof disableModelInvocation === 'string' &&
    disableModelInvocation.trim().toLowerCase() === 'true'
  return {
    name: ownRetainedString(name.trim()),
    description: ownRetainedString(description.trim()),
    ...(manualOnly ? { manualOnly: true as const } : {})
  }
}
