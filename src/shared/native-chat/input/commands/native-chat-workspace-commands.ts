import type { SlashCommandSuggestion } from './native-chat-slash-commands'

export const NATIVE_CHAT_REPO_COMMAND = 'repo'
export const NATIVE_CHAT_WORKTREE_COMMAND = 'worktree'
export const NATIVE_CHAT_WORKSPACE_COMMANDS = [
  NATIVE_CHAT_REPO_COMMAND,
  NATIVE_CHAT_WORKTREE_COMMAND
] as const

export type NativeChatWorkspaceCommandName = (typeof NATIVE_CHAT_WORKSPACE_COMMANDS)[number]

export function isNativeChatWorkspaceCommand(
  name: string | null | undefined
): name is NativeChatWorkspaceCommandName {
  return name === NATIVE_CHAT_REPO_COMMAND || name === NATIVE_CHAT_WORKTREE_COMMAND
}

/** Prepend Orca's `/repo` and `/worktree` rows ahead of agent commands in Bot Chats. */
export function withNativeChatWorkspaceCommands(
  commands: readonly SlashCommandSuggestion[],
  copy: {
    repo: string
    repoArgumentHint: string
    worktree: string
    worktreeArgumentHint: string
  }
): SlashCommandSuggestion[] {
  const rows: SlashCommandSuggestion[] = [
    {
      name: NATIVE_CHAT_REPO_COMMAND,
      description: copy.repo,
      argumentHint: copy.repoArgumentHint,
      aliases: ['project'],
      orcaOwned: true
    },
    {
      name: NATIVE_CHAT_WORKTREE_COMMAND,
      description: copy.worktree,
      argumentHint: copy.worktreeArgumentHint,
      aliases: ['wt'],
      orcaOwned: true
    }
  ]
  return [...rows, ...commands.filter((command) => !isNativeChatWorkspaceCommand(command.name))]
}

export type WorkspaceCommandTrigger = {
  command: NativeChatWorkspaceCommandName
  query: string
  /** Offset in the full draft where `/repo` or `/worktree` starts. */
  from: number
  triggerKey: string
}

const MAX_WORKSPACE_PICKER_QUERY = 80
const WORKSPACE_TRIGGER_RE = /(?:^|\s)\/(repo|worktree)\s+/gi
const EMBEDDED_PILL_LINK_RE = /\]\((?:repo|worktree|folder-ws|worktree-new|bot|bot-chat):/

/** Matches the active `/repo <query>` or `/worktree <query>` under the caret on the current line.
 *  Allows spaces and `/` in `query` so branch names like `feat/auth-refactor` can be filtered. */
export function matchWorkspaceCommandTrigger(before: string): WorkspaceCommandTrigger | null {
  const lastNewline = before.lastIndexOf('\n')
  const lineStart = lastNewline === -1 ? 0 : lastNewline + 1
  const line = before.slice(lineStart)

  let lastMatch: RegExpExecArray | null = null
  WORKSPACE_TRIGGER_RE.lastIndex = 0
  for (
    let match = WORKSPACE_TRIGGER_RE.exec(line);
    match !== null;
    match = WORKSPACE_TRIGGER_RE.exec(line)
  ) {
    lastMatch = match
  }
  if (!lastMatch) {
    return null
  }
  const slashOffset = lastMatch[0].indexOf('/')
  const from = lineStart + lastMatch.index + slashOffset
  const command: NativeChatWorkspaceCommandName =
    lastMatch[1].toLowerCase() === NATIVE_CHAT_REPO_COMMAND
      ? NATIVE_CHAT_REPO_COMMAND
      : NATIVE_CHAT_WORKTREE_COMMAND
  const query = line.slice(lastMatch.index + lastMatch[0].length)
  if (query.length > MAX_WORKSPACE_PICKER_QUERY || EMBEDDED_PILL_LINK_RE.test(query)) {
    return null
  }
  return {
    command,
    query,
    from,
    triggerKey: `workspace:${command}:${from}`
  }
}

/** Detects a bare `/repo` or `/worktree` submitted without picking so the composer can open the picker instead. */
export function parseBareWorkspaceCommandDraft(
  draft: string
): NativeChatWorkspaceCommandName | null {
  const trimmed = draft.trim()
  if (/^\/repo$/i.test(trimmed)) {
    return NATIVE_CHAT_REPO_COMMAND
  }
  if (/^\/worktree$/i.test(trimmed)) {
    return NATIVE_CHAT_WORKTREE_COMMAND
  }
  return null
}
