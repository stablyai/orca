import { parse, postprocess, preprocess } from 'micromark'
import { gfm } from 'micromark-extension-gfm'
import { createChatMathMicromarkExtension } from '../../markdown/chat-markdown-math-micromark'
import {
  DIRECTIVE_MARKERS,
  LEGACY_IDEA_DIRECTIVE_MARKER,
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE,
  parseLegacyNativeChatIdeaDirectiveLine,
  parseNativeChatDirectiveLine,
  type NativeChatDirective
} from './native-chat-visual-directive'
import { scanNativeChatDirectiveLines } from './native-chat-visual-line-scan'
import {
  legacyIdeaMicromarkExtension,
  visualMicromarkExtension
} from './native-chat-visual-micromark'

const extensions = [
  gfm({ singleTilde: false }),
  createChatMathMicromarkExtension(),
  visualMicromarkExtension
]

export function* exactTopLevelLines(
  text: string,
  type: 'nativeChatVisual' | 'nativeChatIdea',
  checkpointOffset = 0,
  checkpointLine = 1
) {
  const parser = parse({
    extensions:
      type === 'nativeChatIdea' ? [...extensions, legacyIdeaMicromarkExtension] : extensions
  })
  // Keep preprocess from stripping a BOM that belongs to an interior line.
  const source = checkpointOffset > 0 ? `\n${text.slice(checkpointOffset)}` : text
  const lineOffset = checkpointOffset > 0 ? checkpointLine - 2 : 0
  const events = postprocess(parser.document().write(preprocess()(source, undefined, true)))
  let depth = 0
  for (const [kind, token, context] of events) {
    if (kind === 'exit') {
      depth--
      continue
    }
    if (depth === 0 && token.type === type) {
      yield { line: token.start.line + lineOffset, source: context.sliceSerialize(token) }
    }
    depth++
  }
}

function topLevelLines<T>(
  text: string,
  type: 'nativeChatVisual' | 'nativeChatIdea',
  parseLine: (source: string) => T | null,
  limit = Infinity
): Map<number, T> {
  const lines = new Map<number, T>()
  const fallback = scanNativeChatDirectiveLines(text, parseLine, lines, limit)
  if (!fallback) {
    return lines
  }
  const { fallbackOffset, fallbackLine } = fallback
  for (const { line, source } of exactTopLevelLines(text, type, fallbackOffset, fallbackLine)) {
    lines.set(line, parseLine(source)!)
    if (lines.size === limit) {
      break
    }
  }
  return lines
}

function topLevelDirectives(text: string, limit: number): Map<number, NativeChatDirective> {
  return topLevelLines(text, 'nativeChatVisual', parseNativeChatDirectiveLine, limit)
}

/** One-based physical lines, with webhook and visual mounts sharing the renderer's limit. */
export function nativeChatMountedDirectives(text: string): Map<number, NativeChatDirective> {
  if (!DIRECTIVE_MARKERS.some((marker) => text.includes(marker))) {
    return new Map()
  }
  return topLevelDirectives(text, NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE)
}

export function withLegacyNativeChatIdeasAsList(text: string): string {
  if (!text.includes(LEGACY_IDEA_DIRECTIVE_MARKER)) {
    return text
  }
  const parts = text.split(/(\r\n?|\n)/)
  for (const [line, idea] of topLevelLines(
    text,
    'nativeChatIdea',
    parseLegacyNativeChatIdeaDirectiveLine
  )) {
    parts[(line - 1) * 2] = `- ${idea}`
  }
  return parts.join('')
}

export function withoutNativeChatVisualDirectiveLines(text: string): string {
  return withoutDirectiveLines(text, Infinity)
}

/** Copy and Find keep overflow directives that the transcript displays literally. */
export function withoutMountedNativeChatVisualDirectiveLines(text: string): string {
  return withoutDirectiveLines(text, NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE)
}

function withoutDirectiveLines(text: string, limit: number): string {
  if (!DIRECTIVE_MARKERS.some((marker) => text.includes(marker))) {
    return text
  }
  const directives = topLevelDirectives(withLegacyNativeChatIdeasAsList(text), limit)
  return stripDirectiveLines(text, new Set(directives.keys()))
}

/** Markdown separates blocks with a blank line, but previews keep only a single newline. */
export function withoutNativeChatVisualDirectiveLinesInBlocks(chunks: readonly string[]): string {
  if (chunks.length <= 1) {
    return withoutNativeChatVisualDirectiveLines(chunks[0] ?? '')
  }
  const displayText = chunks.join('\n')
  if (!DIRECTIVE_MARKERS.some((marker) => displayText.includes(marker))) {
    return displayText
  }
  const directives = topLevelDirectives(
    withLegacyNativeChatIdeasAsList(chunks.join('\n\n')),
    Infinity
  )
  if (!directives.size) {
    return displayText
  }
  const displayLines = new Set<number>()
  let start = 1
  for (const [index, chunk] of chunks.entries()) {
    const rows = chunk.split(/\r\n?|\n/).length
    for (let line = start; line < start + rows; line++) {
      if (directives.has(line)) {
        displayLines.add(line - index)
      }
    }
    // A final CR pairs with the first LF of either separator.
    start += rows + (chunk.endsWith('\r') ? 0 : 1)
  }
  return stripDirectiveLines(displayText, displayLines)
}

function stripDirectiveLines(text: string, directives: ReadonlySet<number>): string {
  if (!directives.size) {
    return text
  }
  const kept: string[] = []
  let skipBlank = false
  const parts = text.split(/(\r\n?|\n)/)
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]
    if (skipBlank && !line.trim()) {
      skipBlank = false
      continue
    }
    if (directives.has(i / 2 + 1)) {
      // Drop one blank neighbour only if removal would leave a double gap.
      skipBlank = !kept.at(-1)?.trim()
      continue
    }
    skipBlank = false
    kept.push(line + (parts[i + 1] ?? ''))
  }
  return kept
    .join('')
    .replace(/^(?:[ \t]*(?:\r\n?|\n))+/, '')
    .replace(/(?:[\r\n][ \t]*)+$/, '')
}

export function collectNativeChatVisualFiles(text: string, out: Set<string>): void {
  if (!text.includes(NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER)) {
    return
  }
  for (const directive of nativeChatMountedDirectives(
    withLegacyNativeChatIdeasAsList(text)
  ).values()) {
    if (directive.kind === 'visual') {
      out.add(directive.value.file)
    }
  }
}
