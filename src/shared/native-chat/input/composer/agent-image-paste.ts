import {
  imagePasteWritesFollowedByText,
  separateImagePasteFromFollowingText
} from '../../../terminal/input/image-paste-following-text'
import { isWindowsAbsolutePathLike } from '../../../file-access/cross-platform-path'
import { filesystemPathToFileUri } from '../../../file-links/file-uri-path'
import { isModuleAliasReference } from './module-alias-reference'

// Whether raw-path paste is verified to create an attachment; others use file references.
export type AgentImageHandling = 'attachment' | 'unsupported'

const IMAGE_ATTACHMENT_AGENTS: ReadonlySet<string> = new Set<string>([
  'claude',
  'openclaude',
  'codex',
  'gemini',
  'cursor',
  'copilot',
  'droid',
  // Grok supports bracketed path/image chips (xAI terminal docs and pager paste.rs).
  'grok'
])

export function getAgentImageHandling(agent: string | null | undefined): AgentImageHandling {
  return agent && IMAGE_ATTACHMENT_AGENTS.has(agent) ? 'attachment' : 'unsupported'
}

/** Quoted file references can resemble image markers when paths contain whitespace. */
export const NATIVE_CHAT_QUOTED_FILE_REFERENCE = /@"(?:\\"|[^"])*"|@'[^']*'/

export function formatNativeChatFileReference(filePath: string): string {
  const bare = `@${filePath}`
  // A name that starts with a quote would otherwise read as a quoted reference.
  if (!/[\s@]/.test(filePath) && !/^["']/.test(filePath) && !isModuleAliasReference(bare)) {
    return bare
  }
  return quoteNativeChatFileReference(filePath)
}

/** Quoted even without need, so text written against it is not read as part of the path. */
export function quoteNativeChatFileReference(filePath: string): string {
  if (!filePath.includes('"')) {
    return `@"${filePath}"`
  }
  if (!filePath.includes("'")) {
    return `@'${filePath}'`
  }
  const escaped = filePath.replace(/"/g, '\\"')
  return `@"${escaped}"`
}

export function matchesNativeChatFileReference(token: unknown, path: string): boolean {
  return (
    token === formatNativeChatFileReference(path) || token === quoteNativeChatFileReference(path)
  )
}

export function formatAgentImagePath(agent: string | null | undefined, filePath: string): string {
  if (
    agent === 'omp' &&
    /[\s@]/.test(filePath) &&
    filePath.includes('"') &&
    filePath.includes("'") &&
    (filePath.startsWith('/') || isWindowsAbsolutePathLike(filePath))
  ) {
    // OMP's mention lexer cannot escape quotes, but its path resolver decodes file URLs.
    return `@"${filesystemPathToFileUri(filePath)}"`
  }
  return getAgentImageHandling(agent) === 'attachment'
    ? filePath
    : formatNativeChatFileReference(filePath)
}

export function agentImagePasteWrites(
  agent: string | null | undefined,
  framedPastes: readonly string[],
  followedByText: boolean
): string[] {
  if (getAgentImageHandling(agent) === 'attachment') {
    return imagePasteWritesFollowedByText(framedPastes, followedByText)
  }
  // TUI paste frames disappear in the editor; file mentions still need word boundaries.
  return framedPastes.map((paste, index) =>
    separateImagePasteFromFollowingText(paste, index < framedPastes.length - 1 || followedByText)
  )
}
