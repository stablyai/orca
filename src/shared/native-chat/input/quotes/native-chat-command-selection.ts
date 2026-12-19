import { nativeChatPlainCommandInput } from '../../tools/native-chat-tool-input-text'
import { unwrapLoginShellCommand } from '../../tools/native-chat-tool-preview-prefix'
import { summarizeToolInput, toolInputCommand } from '../../tools/native-chat-tool-summary'
import { createStyleCaches, edgeFromNode, walkForwardInRange } from './selection-edge-walker'
import { firstCandidateFromStart } from './selection-range-traversal'

// Only a renderer-owned preview can supply clipboard text. Keep it out of copied HTML.
const commandPreviews = new WeakMap<Element, { input: unknown; rowLabel?: string }>()
const PREVIEW = 'data-native-chat-command-preview'

export function nativeChatCommandPreviewRef(input: unknown, rowLabel?: string) {
  return (preview: HTMLElement | null) => {
    if (!preview) {
      return
    }
    preview.setAttribute(PREVIEW, '')
    commandPreviews.set(preview, { input, rowLabel })
    return () => {
      commandPreviews.delete(preview)
      preview.removeAttribute(PREVIEW)
    }
  }
}

export function selectedCommandSources(range: Range) {
  const common = range.commonAncestorContainer
  const container = common instanceof Element ? common : common.parentElement
  const sources = { buttons: new Set<Element>(), text: new Map<Text, string>() }
  if (!container) {
    return sources
  }
  const previews = commandPreviews.has(container)
    ? [container]
    : container.querySelectorAll(`[${PREVIEW}]`)
  const caches = createStyleCaches()
  for (const preview of previews) {
    const node = preview.firstChild
    const source = commandPreviews.get(preview)
    if (!source || !(node instanceof Text) || !range.intersectsNode(node)) {
      continue
    }
    const edge = edgeFromNode(node, range, caches, 'start', false, false)
    const { input, rowLabel } = source
    const raw = nativeChatPlainCommandInput(input)
    // Member rows summarize an already unwrapped command, while headers summarize the raw input.
    const label = rowLabel ?? (raw ? summarizeToolInput(raw) : toolInputCommand(input))
    if (!edge || label !== node.data) {
      continue
    }
    const button = preview.closest('button')
    if (button) {
      sources.buttons.add(button)
    }
    // An argv preview has no original shell text. Joining its arguments would lose their boundaries.
    if (!raw || edge.slice !== node.data) {
      continue
    }
    const command = unwrapLoginShellCommand(raw)
    if (command !== node.data) {
      sources.text.set(node, command)
    }
  }
  return sources
}

export function expandSelectedCommands(
  range: Range,
  text: string,
  sources: ReadonlyMap<Text, string>
): string | null {
  const first = firstCandidateFromStart(range, range.commonAncestorContainer)
  if (!first) {
    return null
  }
  const caches = createStyleCaches()
  const parts: string[] = []
  let cursor = 0
  let copied = 0
  let remaining = sources.size
  // Follow selected words in DOM order so identical prose stays literal and Chromium keeps its line breaks.
  walkForwardInRange(range, first, caches, (node) => {
    if (!(node instanceof Text)) {
      return false
    }
    const edge = edgeFromNode(node, range, caches, 'start', false, false)
    if (!edge) {
      return false
    }
    const command = sources.get(node)
    for (const word of command ? [edge.slice] : (edge.slice.match(/\S+/g) ?? [])) {
      const index = text.indexOf(word, cursor)
      if (index === -1 || text.slice(cursor, index).trim()) {
        return true
      }
      cursor = index + word.length
      if (command) {
        parts.push(text.slice(copied, index), command)
        copied = cursor
        remaining--
      }
    }
    return remaining === 0
  })
  return remaining === 0 ? `${parts.join('')}${text.slice(copied)}` : null
}
