import { splitWorktreeIdForFilesystem } from '../worktree/id'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'

export const REPO_MENTION_PREFIX = 'repo:'
export const WORKTREE_MENTION_PREFIX = 'worktree:'
export const FOLDER_WORKSPACE_MENTION_PREFIX = 'folder-ws:'
export const NEW_WORKTREE_MENTION_PREFIX = 'worktree-new:'

const WORKSPACE_MENTION_RE =
  /\[(?:Repo|Worktree|Folder|New Worktree): ((?:\\[\\[\]]|[^\\[\]\n])+)\]\((repo|worktree|folder-ws|worktree-new):([^)\s@\n]+)(?:@([\w-]+))?\)/g

const escapeLabel = (name: string): string => name.replace(/[\\[\]]/g, '\\$&')

/** Percent-encode IDs including parentheses so paths like `C:\Program Files (x86)\app` stay valid markdown links. */
export function encodeWorkspaceRefId(id: string): string {
  return encodeURIComponent(id).replace(/[()]/g, (ch) => (ch === '(' ? '%28' : '%29'))
}

export function decodeWorkspaceRefId(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

export type WorkspaceMention =
  | { kind: 'repo'; id: string; name: string; server?: string }
  | { kind: 'worktree'; id: string; name: string; server?: string }
  | { kind: 'folder'; id: string; name: string; server?: string }
  | { kind: 'new-worktree'; repoId?: string; name: string; server?: string }

export function repoMentionToken(
  repo: { id: string; displayName: string },
  server?: string
): string {
  return `[Repo: ${escapeLabel(repo.displayName)}](${REPO_MENTION_PREFIX}${encodeWorkspaceRefId(repo.id)}${server ? `@${server}` : ''})`
}

export function worktreeMentionToken(
  worktree: { id: string; label: string },
  server?: string
): string {
  return `[Worktree: ${escapeLabel(worktree.label)}](${WORKTREE_MENTION_PREFIX}${encodeWorkspaceRefId(worktree.id)}${server ? `@${server}` : ''})`
}

export function folderWorkspaceMentionToken(
  folder: { id: string; name: string },
  server?: string
): string {
  return `[Folder: ${escapeLabel(folder.name)}](${FOLDER_WORKSPACE_MENTION_PREFIX}${encodeWorkspaceRefId(folder.id)}${server ? `@${server}` : ''})`
}

export function newWorktreeMentionToken(
  repo?: { id: string; displayName: string },
  server?: string
): string {
  const target = repo ? encodeWorkspaceRefId(repo.id) : 'auto'
  const label = repo ? repo.displayName : 'Auto'
  return `[New Worktree: ${escapeLabel(label)}](${NEW_WORKTREE_MENTION_PREFIX}${target}${server ? `@${server}` : ''})`
}

export function workspaceMentionsAt(
  text: string
): (WorkspaceMention & { start: number; end: number })[] {
  const matches: (WorkspaceMention & { start: number; end: number })[] = []
  for (const found of text.matchAll(WORKSPACE_MENTION_RE)) {
    const name = found[1].replace(/\\(.)/g, '$1')
    const scheme = found[2]
    const rawId = found[3]
    const server = found[4]
    const at = { start: found.index, end: found.index + found[0].length }
    if (scheme === 'worktree-new') {
      if (rawId === 'auto') {
        matches.push({ kind: 'new-worktree', name, ...(server ? { server } : {}), ...at })
      } else {
        const repoId = decodeWorkspaceRefId(rawId)
        if (repoId) {
          matches.push({
            kind: 'new-worktree',
            repoId,
            name,
            ...(server ? { server } : {}),
            ...at
          })
        }
      }
      continue
    }
    const id = decodeWorkspaceRefId(rawId)
    if (!id) {
      continue
    }
    if (scheme === 'repo') {
      matches.push({ kind: 'repo', id, name, ...(server ? { server } : {}), ...at })
    } else if (scheme === 'worktree') {
      matches.push({ kind: 'worktree', id, name, ...(server ? { server } : {}), ...at })
    } else if (scheme === 'folder-ws') {
      matches.push({ kind: 'folder', id, name, ...(server ? { server } : {}), ...at })
    }
  }
  return matches
}

export function workspaceMentionTokens(text: string): WorkspaceMention[] {
  return workspaceMentionsAt(text).map(({ start: _start, end: _end, ...mention }) => mention)
}

export function splitWorkspaceMentions(text: string): (string | WorkspaceMention)[] {
  const parts: (string | WorkspaceMention)[] = []
  let start = 0
  for (const { start: from, end, ...mention } of workspaceMentionsAt(text)) {
    if (from > start) {
      parts.push(text.slice(start, from))
    }
    parts.push(mention)
    start = end
  }
  if (start < text.length) {
    parts.push(text.slice(start))
  }
  return parts
}

export function workspaceMentionLabel(mention: WorkspaceMention): string {
  switch (mention.kind) {
    case 'repo':
      return `Repo: ${mention.name}`
    case 'worktree':
      return `Worktree: ${mention.name}`
    case 'folder':
      return `Folder: ${mention.name}`
    case 'new-worktree':
      return mention.repoId ? `New worktree: ${mention.name}` : 'New worktree'
  }
}

/** Returns the most recent repository referenced before the caret (either directly via `/repo` or via a `/worktree`). */
export function lastMentionedRepoRef(text: string): { repoId: string; server?: string } | null {
  const tokens = workspaceMentionTokens(text)
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i]
    if (token.kind === 'repo') {
      return { repoId: token.id, ...(token.server ? { server: token.server } : {}) }
    }
    if (token.kind === 'worktree') {
      const parsed = splitWorktreeIdForFilesystem(token.id)
      if (parsed?.repoId) {
        return { repoId: parsed.repoId, ...(token.server ? { server: token.server } : {}) }
      }
    }
    if (token.kind === 'new-worktree' && token.repoId) {
      return { repoId: token.repoId, ...(token.server ? { server: token.server } : {}) }
    }
  }
  return null
}

/** Strips quoted message ranges (e.g. `<quoted_room_history>`) before scanning for user-authored mentions. */
export function stripQuotedMessageSpans(
  text: string,
  quoted?: readonly (readonly [number, number])[]
): string {
  if (!quoted || quoted.length === 0) {
    return text
  }
  const sorted = [...quoted]
    .map(([start, end]) => [Math.max(0, start), Math.min(text.length, end)] as const)
    .filter(([start, end]) => start < end)
    .sort((a, b) => a[0] - b[0])
  if (sorted.length === 0) {
    return text
  }
  const kept: string[] = []
  let cursor = 0
  for (const [start, end] of sorted) {
    if (start > cursor) {
      kept.push(text.slice(cursor, start))
    }
    cursor = Math.max(cursor, end)
  }
  if (cursor < text.length) {
    kept.push(text.slice(cursor))
  }
  return kept.join('\n')
}

export function hasWorkspaceMentionLink(content: string): boolean {
  return (
    content.includes(`](${REPO_MENTION_PREFIX}`) ||
    content.includes(`](${WORKTREE_MENTION_PREFIX}`) ||
    content.includes(`](${FOLDER_WORKSPACE_MENTION_PREFIX}`) ||
    content.includes(`](${NEW_WORKTREE_MENTION_PREFIX}`)
  )
}

function inert(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function shellSingleQuote(value: string): string {
  return `'${inert(value).replace(/'/g, `'\\''`)}'`
}

export type BotWorkspaceContextEntry =
  | {
      kind: 'repo'
      id: string
      name: string
      path?: string
      isFolder?: boolean
      server?: { id: string; name: string }
      notFound?: boolean
    }
  | {
      kind: 'worktree'
      id: string
      name: string
      branch?: string
      repoId?: string
      repoName?: string
      path?: string
      server?: { id: string; name: string }
      notFound?: boolean
    }
  | {
      kind: 'folder'
      id: string
      name: string
      path?: string
      server?: { id: string; name: string }
      notFound?: boolean
    }
  | {
      kind: 'new-worktree'
      repoId?: string
      name: string
      path?: string
      server?: { id: string; name: string }
      notFound?: boolean
    }

/** Formats `<orca_context>` instructions for workspace/repo/worktree references in a user prompt. */
export function botWorkspaceMentionContext(
  entries: readonly BotWorkspaceContextEntry[]
): string | null {
  if (entries.length === 0) {
    return null
  }
  const lines = entries.map((entry) => {
    const where = entry.server
      ? ` on paired computer ${JSON.stringify(inert(entry.server.name))}`
      : ''
    const onFlag = entry.server ? ` --on ${shellSingleQuote(entry.server.id)}` : ''
    const shown = inert(entry.name)
    switch (entry.kind) {
      case 'repo': {
        if (entry.notFound) {
          return `The user referenced repository ${JSON.stringify(shown)} (id ${inert(entry.id)})${where}, but it is no longer registered. Tell the user and do not guess another repository.`
        }
        const pathInfo = entry.path ? `, path: ${shellSingleQuote(entry.path)}` : ''
        if (entry.isFolder) {
          return `${JSON.stringify(shown)} is a folder project${where} (repo id: ${shellSingleQuote(entry.id)}${pathInfo}). It has no git worktrees; work directly in that folder.`
        }
        return `${JSON.stringify(shown)} is a registered git repository${where} (repo id: ${shellSingleQuote(entry.id)}${pathInfo}). To start a worker in a new worktree for it, run \`orca orchestration worker-start --worktree new-child --repo ${shellSingleQuote(`id:${entry.id}`)}${onFlag} --agent <agent> --spec …\`.`
      }
      case 'worktree': {
        if (entry.notFound) {
          return `The user referenced worktree ${JSON.stringify(shown)} (id ${inert(entry.id)})${where}, but it no longer exists. Tell the user and do not guess another worktree.`
        }
        const repoPart = entry.repoName
          ? ` in repository ${JSON.stringify(inert(entry.repoName))}`
          : ''
        const branchPart = entry.branch ? `branch: ${JSON.stringify(inert(entry.branch))}, ` : ''
        const pathPart = entry.path ? `, path: ${shellSingleQuote(entry.path)}` : ''
        return `${JSON.stringify(shown)} is an existing git worktree${repoPart}${where} (${branchPart}worktree id: ${shellSingleQuote(entry.id)}${pathPart}). To start a worker directly in this worktree, run \`orca orchestration worker-start --worktree ${shellSingleQuote(`id:${entry.id}`)}${onFlag} --agent <agent> --spec …\` (omit \`--repo\`).`
      }
      case 'folder': {
        if (entry.notFound) {
          return `The user referenced folder workspace ${JSON.stringify(shown)} (id ${inert(entry.id)})${where}, but it no longer exists. Tell the user.`
        }
        const selector = folderWorkspaceKey(inert(entry.id))
        const pathPart = entry.path ? `, path: ${shellSingleQuote(entry.path)}` : ''
        return `${JSON.stringify(shown)} is a folder workspace${where} (selector: ${shellSingleQuote(selector)}${pathPart}).`
      }
      case 'new-worktree': {
        if (entry.repoId && entry.notFound) {
          return `The user asked to create a new worktree in repository ${JSON.stringify(shown)} (id ${inert(entry.repoId)})${where}, but that repository is no longer registered. Tell the user.`
        }
        if (entry.repoId) {
          const pathPart = entry.path ? `, path: ${shellSingleQuote(entry.path)}` : ''
          return `The user asked to create a new worktree in repository ${JSON.stringify(shown)}${where} (repo id: ${shellSingleQuote(entry.repoId)}${pathPart}). Start a worker in a new worktree with \`orca orchestration worker-start --worktree new-child --repo ${shellSingleQuote(`id:${entry.repoId}`)}${onFlag} --agent <agent> --spec …\`.`
        }
        return `The user asked to create a new worktree${where}. Start a worker in a new worktree with \`orca orchestration worker-start --worktree new-child --repo <selector>${onFlag} --agent <agent> --spec …\`.`
      }
    }
  })
  return `<orca_context>${lines.join('\n')}</orca_context>`
}
