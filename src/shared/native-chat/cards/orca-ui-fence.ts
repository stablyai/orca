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

type Fence = { marker: string; indent: number; language: string; start: number; lines: string[] }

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

/**
 * Walks a message's lines once: calls `onFence` for each fenced block (closed or still open at the
 * end) and `onLine` for every line outside fences.
 */
function walkFences(
  text: string,
  onFence: (fence: Fence, closed: boolean, endLine: number) => void,
  onLine: (line: string, index: number) => void
): void {
  const lines = text.split('\n')
  let fence: Fence | null = null
  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/\r$/, '')
    if (fence) {
      if (closes(fence, line)) {
        onFence(fence, true, index)
        fence = null
      } else if (fence.language === ORCA_UI_FENCE_LANGUAGE) {
        fence.lines.push(dedent(line, fence.indent))
      }
      return
    }
    const opener = OPENER.exec(line)
    if (opener) {
      fence = {
        indent: opener[1].length,
        marker: opener[2],
        language: opener[3] ?? '',
        start: index,
        lines: []
      }
      return
    }
    onLine(line, index)
  })
  if (fence) {
    onFence(fence, false, lines.length - 1)
  }
}

/** Cards in a message, in order, capped per message. */
export function orcaUiBlocksOf(text: string): OrcaUiTextBlock[] {
  if (!text.includes(ORCA_UI_FENCE_LANGUAGE)) {
    return []
  }
  const blocks: OrcaUiTextBlock[] = []
  walkFences(
    text,
    (fence, closed) => {
      if (
        fence.language === ORCA_UI_FENCE_LANGUAGE &&
        blocks.length < ORCA_UI_MAX_BLOCKS_PER_MESSAGE
      ) {
        blocks.push({ kind: 'inline', source: fence.lines.join('\n'), closed })
      }
    },
    (line) => {
      const directive =
        blocks.length < ORCA_UI_MAX_BLOCKS_PER_MESSAGE && line.includes('::orca-ui{')
          ? parseNativeChatCardDirectiveLine(line)
          : null
      if (directive) {
        blocks.push({ kind: 'file', file: directive.file })
      }
    }
  )
  return blocks
}

/** The text with ```orca-ui and ```orca-ui-action fences removed, for previews, copy and replies. */
export function withoutOrcaUiFences(text: string): string {
  if (!text.includes(ORCA_UI_FENCE_LANGUAGE)) {
    return text
  }
  const dropped = new Set<number>()
  walkFences(
    text,
    (fence, _closed, endLine) => {
      if (
        fence.language === ORCA_UI_FENCE_LANGUAGE ||
        fence.language === ORCA_UI_ACTION_FENCE_LANGUAGE
      ) {
        for (let line = fence.start; line <= endLine; line += 1) {
          dropped.add(line)
        }
      }
    },
    () => {}
  )
  if (dropped.size === 0) {
    return text
  }
  return text
    .split('\n')
    .filter((_, index) => !dropped.has(index))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
