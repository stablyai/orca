import type { Element, Nodes, Root } from 'hast'
import {
  isAutoLinkText,
  isNativeChatFileHref,
  isPlainAutoLinkText,
  replaceChatEmojiShortcodesWithOffsets,
  type EmojiShortcodeReplacement
} from './chat-emoji-shortcodes'

const SKIPPED_TAGS = new Set(['code', 'pre', 'kbd', 'svg', 'math', 'script', 'style'])
const MATH_CLASSES = new Set(['katex', 'math-inline', 'math-display', 'language-math'])

const replacements = new WeakMap<object, EmojiShortcodeReplacement>()

/** Replacement metadata recorded for a hast text node whose shortcodes were expanded. */
export function getEmojiShortcodeReplacement(node: object): EmojiShortcodeReplacement | undefined {
  return replacements.get(node)
}

function isSkippedElement(node: Element): boolean {
  if (SKIPPED_TAGS.has(node.tagName)) {
    return true
  }
  if (node.properties.dataOrcaMention !== undefined) {
    return true
  }
  const className = node.properties.className
  if (Array.isArray(className) && className.some((name) => MATH_CLASSES.has(String(name)))) {
    return true
  }
  if (node.tagName === 'a') {
    const href = node.properties.href
    if (typeof href === 'string' && isNativeChatFileHref(href)) {
      return true
    }
    if (node.children.length === 1 && node.children[0]?.type === 'text') {
      const text = node.children[0].value
      if (typeof href === 'string' ? isAutoLinkText(href, text) : isPlainAutoLinkText(text)) {
        return true
      }
    }
  }
  return false
}

/** Draws `:shortcode:` emoji in chat prose; code, math, kbd, mentions, file links, and bare autolinks stay literal. */
export function rehypeChatEmojiShortcodes(): (tree: Root) => void {
  return (tree) => {
    const stack: Nodes[] = [tree]
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (node.type === 'text') {
        const replaced = replaceChatEmojiShortcodesWithOffsets(node.value)
        if (replaced) {
          node.value = replaced.value
          replacements.set(node, replaced)
        }
      } else if (node.type === 'root' || (node.type === 'element' && !isSkippedElement(node))) {
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push(node.children[i])
        }
      }
    }
  }
}
