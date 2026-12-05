// Where cards sit in reply text: ```orca-ui fenced blocks and ::orca-ui{file="…"} lines, in order.
// The visible follow-up a card click sends carries its A2UI action in a ```orca-ui-action fence.

import { parseNativeChatCardDirectiveLine } from '../visuals/native-chat-visual-directive'

/** The A2UI version this chat speaks (a2ui.org/specification/v1_0). */
export const ORCA_UI_PROTOCOL_VERSION = '1.0'
export const ORCA_UI_FENCE_LANGUAGE = 'orca-ui'
export const ORCA_UI_ACTION_FENCE_LANGUAGE = 'orca-ui-action'
/** Cards per message, like visuals: bounds parse and render work in one reply. */
export const ORCA_UI_MAX_BLOCKS_PER_MESSAGE = 8

export type OrcaUiTextBlock =
  | { kind: 'inline'; source: string; closed: boolean }
  | { kind: 'file'; file: string }

const OPENER = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/

/** The fence's language: the info string's first word, as markdown renderers read it. */
export function isOrcaUiFenceLanguage(language: string | null | undefined): boolean {
  return language?.trim().split(/\s+/)[0] === ORCA_UI_FENCE_LANGUAGE
}

type Fence = { marker: string; indent: number; language: string; lines: string[] }

function closes(fence: Fence, line: string): boolean {
  const trimmed = line.trim()
  return (
    trimmed.length >= fence.marker.length &&
    trimmed[0] === fence.marker[0] &&
    /^(`+|~+)$/.test(trimmed)
  )
}

function dedent(line: string, indent: number): string {
  let cut = 0
  while (cut < indent && (line[cut] === ' ' || line[cut] === '\t')) {
    cut += 1
  }
  return line.slice(cut)
}

/** Cards in a message, in order, capped per message; fences inside other fences don't count. */
export function orcaUiBlocksOf(text: string): OrcaUiTextBlock[] {
  if (!text.includes(ORCA_UI_FENCE_LANGUAGE)) {
    return []
  }
  const blocks: OrcaUiTextBlock[] = []
  let fence: Fence | null = null
  const add = (block: OrcaUiTextBlock): void => {
    if (blocks.length < ORCA_UI_MAX_BLOCKS_PER_MESSAGE) {
      blocks.push(block)
    }
  }
  const end = (closed: boolean): void => {
    if (fence?.language === ORCA_UI_FENCE_LANGUAGE) {
      add({ kind: 'inline', source: fence.lines.join('\n'), closed })
    }
    fence = null
  }
  for (const rawLine of text.split('\n')) {
    if (blocks.length >= ORCA_UI_MAX_BLOCKS_PER_MESSAGE) {
      return blocks
    }
    const line = rawLine.replace(/\r$/, '')
    if (fence) {
      if (closes(fence, line)) {
        end(true)
      } else if (fence.language === ORCA_UI_FENCE_LANGUAGE) {
        fence.lines.push(dedent(line, fence.indent))
      }
      continue
    }
    const opener = OPENER.exec(line)
    if (opener) {
      fence = { indent: opener[1].length, marker: opener[2], language: opener[3] ?? '', lines: [] }
    } else if (line.includes('::orca-ui{')) {
      const directive = parseNativeChatCardDirectiveLine(line)
      if (directive) {
        add({ kind: 'file', file: directive.file })
      }
    }
  }
  end(false)
  return blocks
}
