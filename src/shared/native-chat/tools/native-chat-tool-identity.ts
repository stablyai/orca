import type { CopyTranslate } from '../../i18n/english-translate'
import type { NativeChatMcpAppRef } from '../mcp-apps/native-chat-mcp-app'
import { formatNativeChatDuration } from '../transcript/turns/native-chat-turn-status'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export type NativeChatWebSearchResult = { title: string; url: string }

export type NativeChatMcpIdentity = {
  server: string
  tool: string
  plugin?: { key: string; server: string }
}

export type NativeChatToolMetadata = {
  /** Clipped task labels cannot reliably identify the same task in another snapshot. */
  taskInputShortened?: true
  mcpIdentity?: NativeChatMcpIdentity
  exitCode?: number
  durationMs?: number
  webSearchResults?: NativeChatWebSearchResult[]
  /** Host attachment-store paths of images the tool returned; the bytes never ride the journal. */
  outputImagePaths?: string[]
  /** The same for a call that read an image file; separate because older clients draw
   *  `outputImagePaths` in place of the file. */
  readImagePaths?: string[]
}

/** A block names its app's journal row; the host keeps where the app is stored. */
export type NativeChatToolCallBlockMetadata = NativeChatToolMetadata & {
  mcpApp?: NativeChatMcpAppRef
}

export function toolExecutionMetadata(item: Record<string, unknown>): NativeChatToolMetadata {
  const durationMs = item.durationMs ?? item.duration_ms
  return {
    ...(typeof item.exitCode === 'number' && Number.isSafeInteger(item.exitCode)
      ? { exitCode: item.exitCode }
      : {}),
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? { durationMs }
      : {})
  }
}

export function formatToolDuration(durationMs: unknown, t: CopyTranslate): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null
  }
  return durationMs < 1000
    ? t('components.native-chat.tool.milliseconds', '{{value0}}ms', {
        value0: Math.round(durationMs)
      })
    : formatNativeChatDuration(durationMs / 1000, t)
}

/** Only explicit provider identity or the reserved MCP prefix proves a tool is MCP. */
export function rawMcpToolIdentity(
  name: string,
  identity?: NativeChatMcpIdentity
): NativeChatMcpIdentity | null {
  const match = /^mcp__([^\s]+?)__(\S+)$/.exec(name.trim())
  const server = identity?.server ?? match?.[1]
  const tool = identity?.tool ?? match?.[2]
  if (!server || !tool) {
    return null
  }
  return { server, tool }
}

export function mcpToolIdentity(
  name: string,
  identity?: NativeChatMcpIdentity
): NativeChatMcpIdentity | null {
  const raw = rawMcpToolIdentity(name, identity)
  if (!raw) {
    return null
  }
  const { server, tool } = raw
  const label = server.replace(/[_-]+/g, ' ')
  return {
    server: label.charAt(0).toUpperCase() + label.slice(1),
    tool: tool.replace(/[_-]+/g, ' ')
  }
}

export const MAX_TOOL_SEARCH_RESULTS = 5
const MAX_SEARCH_RESULT_SCAN = 100
const MAX_SEARCH_URL_LENGTH = 2048
const MAX_SEARCH_TITLE_LENGTH = 200

/** A bounded, link-safe subset; the provider's full output remains the detail fallback. */
export function toolWebSearchResults(value: unknown): NativeChatWebSearchResult[] {
  if (!Array.isArray(value)) {
    return []
  }
  const results: NativeChatWebSearchResult[] = []
  const seen = new Set<string>()
  for (const entry of value.slice(0, MAX_SEARCH_RESULT_SCAN)) {
    if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') {
      continue
    }
    const url = entry.url.trim()
    if (url.length > MAX_SEARCH_URL_LENGTH || !/^https?:\/\//i.test(url)) {
      continue
    }
    try {
      const parsed = new URL(url)
      if (!parsed.hostname || parsed.username || parsed.password || seen.has(parsed.href)) {
        continue
      }
      seen.add(parsed.href)
    } catch {
      continue
    }
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    results.push({ title: sliceAtCodeUnitLimit(title, MAX_SEARCH_TITLE_LENGTH) || url, url })
    if (results.length === MAX_TOOL_SEARCH_RESULTS) {
      break
    }
  }
  return results
}
