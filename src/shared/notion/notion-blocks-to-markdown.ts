import {
  codeBlockToMarkdown,
  linkBlockToMarkdown,
  tableToMarkdown,
  titleBlockToMarkdown,
  toFencedCode,
  unsupportedBlockToMarkdown
} from './notion-leaf-blocks-to-markdown'
import { normalizeNotionText } from './notion-markdown-escape'
import { asRecord, notionRichTextToMarkdown } from './notion-rich-text-to-markdown'

/** A block as the Notion API returns it, with fetched child blocks attached as `children`. */
export type NotionBlock = {
  type: string
  children?: NotionBlock[]
  [payload: string]: unknown
}

const MAX_DEPTH = 32
// Why: an empty list item would otherwise read as a setext underline or plain text.
const EMPTY_ITEM = '\u200b'
const LINK_BLOCK_LABELS: Record<string, string> = {
  image: 'Image',
  file: 'File',
  pdf: 'PDF',
  video: 'Video',
  audio: 'Audio',
  bookmark: 'Bookmark',
  embed: 'Embed',
  link_preview: 'Link'
}

type Rendered = { markdown: string; isListItem: boolean }

function join(parts: Rendered[]): string {
  return parts.reduce((out, part, index) => {
    const tight = part.isListItem && parts[index - 1]?.isListItem
    return index === 0 ? part.markdown : `${out}${tight ? '\n' : '\n\n'}${part.markdown}`
  }, '')
}

function prefixLines(markdown: string, first: string, rest: string): string {
  return markdown
    .split('\n')
    .map((line, index) => (index === 0 ? first + line : line ? rest + line : rest.trimEnd()))
    .join('\n')
}

function listItem(marker: string, indent: number, text: string, children: Rendered[]): string {
  let body = text || EMPTY_ITEM
  if (children.length > 0) {
    body += `${children[0].isListItem ? '\n' : '\n\n'}${join(children)}`
  }
  return prefixLines(body, marker, ' '.repeat(indent))
}

function renderBlocks(blocks: unknown, depth: number): Rendered[] {
  if (!Array.isArray(blocks) || depth > MAX_DEPTH) {
    return []
  }
  const out: Rendered[] = []
  let number = 0
  for (const block of blocks) {
    const source = asRecord(block)
    const type = normalizeNotionText(source.type)
    const payload = asRecord(source[type])
    const text = notionRichTextToMarkdown(payload.rich_text)
    const childBlocks = source.children ?? payload.children
    const children = (): Rendered[] => renderBlocks(childBlocks, depth + 1)
    const push = (markdown: string, isListItem = false): void => {
      if (markdown) {
        out.push({ markdown, isListItem })
      }
    }
    const pushWithChildren = (markdown: string): void => {
      push(markdown)
      out.push(...children())
    }
    number = type === 'numbered_list_item' ? number + 1 : 0

    switch (type) {
      case 'paragraph':
        pushWithChildren(text)
        break
      case 'heading_1':
      case 'heading_2':
      case 'heading_3':
      case 'heading_4': {
        const title = notionRichTextToMarkdown(payload.rich_text, { singleLine: true })
        pushWithChildren(title && `${'#'.repeat(Number(type.at(-1)))} ${title}`)
        break
      }
      case 'bulleted_list_item':
      case 'toggle':
        push(listItem('- ', 2, text, children()), true)
        break
      case 'numbered_list_item':
        push(listItem(`${number}. `, `${number}. `.length, text, children()), true)
        break
      case 'to_do': {
        const marker = payload.checked === true ? '- [x] ' : '- [ ] '
        push(listItem(marker, 2, text, children()), true)
        break
      }
      case 'quote':
      case 'callout': {
        const icon = normalizeNotionText(asRecord(payload.icon).emoji)
        const head = icon && /^\p{Extended_Pictographic}/u.test(icon) ? `${icon} ${text}` : text
        const body = join([
          ...(head ? [{ markdown: head.trim(), isListItem: false }] : []),
          ...children()
        ])
        push(body && prefixLines(body, '> ', '> '))
        break
      }
      case 'code':
        push(codeBlockToMarkdown(payload))
        break
      case 'equation':
        push(toFencedCode(normalizeNotionText(payload.expression), 'latex'))
        break
      case 'divider':
        push('---')
        break
      case 'table':
        push(tableToMarkdown(payload, Array.isArray(childBlocks) ? childBlocks : []))
        break
      case 'child_page':
        push(titleBlockToMarkdown('Page', payload))
        break
      case 'child_database':
        push(titleBlockToMarkdown('Database', payload))
        break
      case 'column_list':
      case 'column':
      case 'synced_block':
        out.push(...children())
        break
      case 'breadcrumb':
      case 'table_of_contents':
        break
      default:
        if (Object.hasOwn(LINK_BLOCK_LABELS, type)) {
          push(linkBlockToMarkdown(LINK_BLOCK_LABELS[type], payload))
        } else {
          pushWithChildren(unsupportedBlockToMarkdown(type))
        }
    }
  }
  return out
}

export function notionBlocksToMarkdown(blocks: readonly NotionBlock[]): string {
  return join(renderBlocks(blocks, 0))
}
