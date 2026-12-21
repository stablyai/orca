import {
  PLUGIN_CHAT_LINK_MATCH_LIMIT,
  PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH,
  pluginChatLinkPatternProblem
} from './plugin-chat-link-contribution'

/** One plugin chat link, compiled once per plugin list. */
export type PluginChatLinkMatcher = {
  pluginKey: string
  linkId: string
  regex: RegExp
}

export type PluginChatLinkHit = {
  pluginKey: string
  linkId: string
  text: string
}

type MarkdownNode = {
  type: string
  value?: string
  data?: unknown
  children?: MarkdownNode[]
}

/** Hast property sanitize lets through to the span renderer: `<pluginKey> <linkId>`. */
export const PLUGIN_CHAT_LINK_PROPERTY = 'dataOrcaPluginLink'

const WORD = '[\\p{L}\\p{N}_]'

export function compilePluginChatLink(
  pluginKey: string,
  linkId: string,
  pattern: string
): PluginChatLinkMatcher | null {
  // Why re-check: a manifest from an older Orca, or a dev folder mid-edit, may reach here.
  if (pluginChatLinkPatternProblem(pattern)) {
    return null
  }
  return {
    pluginKey,
    linkId,
    regex: new RegExp(`(?<!${WORD})(?:${pattern})(?!${WORD})`, 'gu')
  }
}

function hitsIn(
  value: string,
  matchers: readonly PluginChatLinkMatcher[]
): { index: number; end: number; matcher: PluginChatLinkMatcher }[] {
  const hits: { index: number; end: number; matcher: PluginChatLinkMatcher }[] = []
  for (const matcher of matchers) {
    matcher.regex.lastIndex = 0
    for (const match of value.matchAll(matcher.regex)) {
      const text = match[0]
      if (text.length > 0 && text.length <= PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH) {
        hits.push({ index: match.index, end: match.index + text.length, matcher })
      }
    }
  }
  // Earlier first; on a tie the longer one, then the plugin listed first.
  hits.sort((a, b) => a.index - b.index || b.end - a.end)
  const kept: typeof hits = []
  for (const hit of hits) {
    if (kept.length === 0 || hit.index >= kept.at(-1)!.end) {
      kept.push(hit)
    }
  }
  return kept
}

/**
 * Turns plugin chat link text in an mdast tree into spans the renderer draws as links, in place.
 * Code, links, images and text an earlier pass already drew stay as they are.
 */
export function markPluginChatLinks(
  node: MarkdownNode,
  matchers: readonly PluginChatLinkMatcher[],
  budget = { left: PLUGIN_CHAT_LINK_MATCH_LIMIT }
): void {
  if (
    matchers.length === 0 ||
    !node.children ||
    node.type === 'link' ||
    node.type === 'linkReference' ||
    node.type === 'image'
  ) {
    return
  }
  const next: MarkdownNode[] = []
  for (const child of node.children) {
    if (
      budget.left <= 0 ||
      child.type !== 'text' ||
      child.value === undefined ||
      child.data !== undefined
    ) {
      markPluginChatLinks(child, matchers, budget)
      next.push(child)
      continue
    }
    const value = child.value
    let cursor = 0
    for (const hit of hitsIn(value, matchers)) {
      if (budget.left <= 0) {
        break
      }
      budget.left -= 1
      if (hit.index > cursor) {
        next.push({ type: 'text', value: value.slice(cursor, hit.index) })
      }
      const text = value.slice(hit.index, hit.end)
      next.push({
        type: 'pluginChatLink',
        data: {
          hName: 'span',
          hProperties: {
            [PLUGIN_CHAT_LINK_PROPERTY]: `${hit.matcher.pluginKey} ${hit.matcher.linkId}`
          }
        },
        children: [{ type: 'text', value: text }]
      } as MarkdownNode)
      cursor = hit.end
    }
    if (cursor === 0) {
      next.push(child)
    } else if (cursor < value.length) {
      next.push({ type: 'text', value: value.slice(cursor) })
    }
  }
  node.children = next
}
