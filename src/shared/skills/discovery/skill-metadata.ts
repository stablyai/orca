import { ownRetainedString } from '../../text/own-retained-string'
import type { SkillFrontmatterSummary } from './skills'

type FrontmatterValue = string | string[]

// Captures the optional indentation indicator, which YAML allows before or after the chomping one.
const BLOCK_SCALAR_HEADER = /^[|>](?:([1-9])[+-]?|[+-]([1-9])?)?(?:\s+#.*)?$/
const NESTED_MAPPING_KEY = /^[A-Za-z0-9_-]+:(?:\s|$)/
const DOUBLE_QUOTED_SCALAR = /^"((?:[^"\\]|\\[\s\S])*)"(?:\s+#[\s\S]*)?$/
const SINGLE_QUOTED_SCALAR = /^'((?:[^']|'')*)'(?:\s+#[\s\S]*)?$/

const unescapeDoubleQuoted = (inner: string): string => inner.replace(/\\(["\\])/g, '$1')
const unescapeSingleQuoted = (inner: string): string => inner.replace(/''/g, "'")

function stripQuotePair(value: string): string {
  const trimmed = value.trim()
  const doubleQuoted = DOUBLE_QUOTED_SCALAR.exec(trimmed)
  if (doubleQuoted) {
    return unescapeDoubleQuoted(doubleQuoted[1])
  }
  const singleQuoted = SINGLE_QUOTED_SCALAR.exec(trimmed)
  if (singleQuoted) {
    return unescapeSingleQuoted(singleQuoted[1])
  }
  // Malformed quoting (e.g. 'Don't do this') keeps the lenient outer-quote strip.
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1))
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return unescapeSingleQuoted(trimmed.slice(1, -1))
  }
  return trimmed
}

function parseYamlFrontmatter(raw: string): Record<string, FrontmatterValue> {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r$/, '').split('\n')
  const data: Record<string, FrontmatterValue> = {}
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!match) {
      index += 1
      continue
    }

    const key = match[1]
    let value = match[2].trim()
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

    const isPlainScalar = !/^["']/.test(value)
    const folded: string[] = []
    let segment: string | null = value
    // YAML folds a scalar's more-indented continuation lines into one space-joined value;
    // a plain scalar ends at an inline ' #' comment.
    while (segment !== null) {
      const commentStart = isPlainScalar ? segment.search(/\s#/) : -1
      folded.push(commentStart === -1 ? segment : segment.slice(0, commentStart))
      index += 1
      segment =
        commentStart === -1 && index < lines.length && /^\s+[^\s#]/.test(lines[index])
          ? lines[index].trim()
          : null
    }
    data[key] = stripQuotePair(folded.join(' '))
  }
  return data
}

// CommonMark fenced code blocks (``` or ~~~, matched by character and minimum length) hide a
// skill's name and description; their lines become blanks so paragraph and heading reads skip them.
function outsideFencedCodeBlocks(body: string): string {
  let masked = ''
  let fence: { marker: string; length: number } | null = null
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!fence) {
      if (match) {
        fence = { marker: match[1]![0]!, length: match[1]!.length }
        masked += '\n'
        continue
      }
      masked += `${line}\n`
      continue
    }
    if (
      match &&
      match[1]![0] === fence.marker &&
      match[1]!.length >= fence.length &&
      !match[2]!.trim()
    ) {
      fence = null
    }
    masked += '\n'
  }
  return masked
}

function firstHeading(body: string): string | null {
  const match = /^#\s+(.+)$/m.exec(outsideFencedCodeBlocks(body))
  return match?.[1].trim() || null
}

function firstParagraph(body: string): string | null {
  const lines = outsideFencedCodeBlocks(body).split('\n')
  const paragraph: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('```')) {
      if (paragraph.length > 0) {
        break
      }
      continue
    }
    paragraph.push(trimmed)
    if (paragraph.join(' ').length > 240) {
      break
    }
  }
  return paragraph.length > 0 ? paragraph.join(' ') : null
}

export function summarizeSkillMarkdown(markdown: string): SkillFrontmatterSummary {
  const normalized = markdown.replace(/^\uFEFF/, '')
  const frontmatterMatch = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(normalized)
  const body = frontmatterMatch ? normalized.slice(frontmatterMatch[0].length) : normalized
  const frontmatter = frontmatterMatch ? parseYamlFrontmatter(frontmatterMatch[1]) : {}
  const nameValue = frontmatter.name
  const descriptionValue = frontmatter.description
  const name =
    typeof nameValue === 'string' && nameValue.trim() ? nameValue.trim() : firstHeading(body)
  const description =
    typeof descriptionValue === 'string' && descriptionValue.trim()
      ? descriptionValue.trim()
      : firstParagraph(body)
  // Cached summaries must not pin the decoded SKILL.md they were sliced from.
  return {
    name: name ? ownRetainedString(name) : null,
    description: description ? ownRetainedString(description) : null
  }
}

/** The name and description a SKILL.md declares in frontmatter; null when either is missing, so
 *  arbitrary text never stands in for them. */
export function declaredSkillMetadata(
  markdown: string
): { name: string; description: string } | null {
  const match = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(markdown.replace(/^\uFEFF/, ''))
  if (!match) {
    return null
  }
  const { name, description } = parseYamlFrontmatter(match[1])
  return typeof name === 'string' &&
    name.trim() &&
    typeof description === 'string' &&
    description.trim()
    ? { name: ownRetainedString(name.trim()), description: ownRetainedString(description.trim()) }
    : null
}
