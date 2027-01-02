import type { AiVaultAgent, AiVaultSession } from '../contracts/ai-vault-types'
import type { AiVaultSessionMovedTo } from '../contracts/ai-vault-session-moved-to'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'

// Keep the clipboard write within the browser's user activation window.
export const AI_VAULT_COPY_COMMAND_TIMEOUT_MS = 2_000

export type AiVaultConversationCopy = {
  sessionId: string
  filePath?: string
}

export type AiVaultPrepareSessionResumeArgs = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'codexHome' | 'executionHostId'
> &
  Partial<Pick<AiVaultSession, 'sessionId'>> & {
    /** A fork only reads the conversation, so a native chat that owns it does not refuse it.
     *  Older hosts drop the field and refuse as for a resume. */
    fork?: boolean
    /** With fork, a terminal chat's copy stops at this transcript entry (Claude only). */
    forkThroughEntryId?: string
    /** With fork, the copy goes where Claude resumes it in this folder (another worktree). */
    destinationCwd?: string
    /** A copied command has no launch step to pick the account, so it asks for system-home rows too. */
    followSelectedAccount?: boolean
  }

/** A host that cuts a terminal chat's fork at an entry and places it for another worktree. */
export const AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY = 'ai-vault.terminal-fork-cut.v1' as const

export const AI_VAULT_CHAT_FORK_SOURCE_CAPABILITY = 'ai-vault.chat-fork-source.v1' as const

/** A host that cuts a Claude chat for another host to fetch (aiVault.exportChatFork and its reads). */
export const AI_VAULT_CHAT_FORK_EXPORT_CAPABILITY = 'ai-vault.chat-fork-export.v1' as const

/** A host that places a Claude chat sent from another host, and launches it through
 *  session.tabs.createTerminal's sourceChatImport. */
export const AI_VAULT_CHAT_FORK_IMPORT_CAPABILITY = 'ai-vault.chat-fork-import.v1' as const

export type AiVaultChatForkSource = Pick<
  AiVaultSession,
  'agent' | 'sessionId' | 'filePath' | 'cwd' | 'codexHome'
> & { fresh?: true; executionHostPlatform: NodeJS.Platform; sourceAgent: AiVaultAgent }

export type AiVaultPrepareChatForkArgs = {
  sourceChat: { sessionId: string; workspaceId: string }
  executionHostId?: string
  fork: true
}

/** Omit codexHome so even older hosts that strip unknown fields reject this as a resume. */
export type AiVaultCopyCommandRequest = Pick<
  AiVaultSession,
  'filePath' | 'executionHostId' | 'hostPairingRevision'
> & {
  agent: 'opencode2'
  copyCommandOnly: true
}

/** Asks where the chat's folder is now, preparing nothing. Older hosts reject it as they do a copy command. */
export type AiVaultChatFolderRequest = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'executionHostId'
> & { chatFolder: AiVaultChatFolder }

/** What the row says of its folder; the times decide whether the chat ended before a move. */
export type AiVaultChatFolder = {
  cwd: string
  createdAt?: string
  updatedAt?: string
  latestCwd?: string
}

export type AiVaultChatFolderSession = Pick<
  AiVaultSession,
  'agent' | 'cwd' | 'filePath' | 'executionHostId'
> &
  Partial<Pick<AiVaultSession, 'createdAt' | 'updatedAt' | 'modifiedAt' | 'latestCwd'>>

/** Null for a chat outside WSL, whose folder "Move to your Windows drive…" can't have moved. */
export function aiVaultChatFolderRequest(
  session: AiVaultChatFolderSession
): AiVaultChatFolderRequest | null {
  const { agent, filePath, executionHostId, cwd, createdAt, latestCwd } = session
  if (!cwd || !filePath || !(parseWslUncPath(cwd) ?? parseWslUncPath(filePath))) {
    return null
  }
  const updatedAt = session.updatedAt ?? session.modifiedAt
  return {
    agent,
    filePath,
    executionHostId,
    chatFolder: {
      cwd,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(latestCwd ? { latestCwd } : {})
    }
  }
}

export type AiVaultPrepareSessionResumeRequest =
  | AiVaultChatFolderRequest
  | AiVaultPrepareSessionResumeArgs
  | AiVaultPrepareChatForkArgs
  | AiVaultCopyCommandRequest

// The pairing revision belongs to the caller, not the remote host's resume contract.
export function runtimeAiVaultResumeParams(
  args: AiVaultPrepareSessionResumeRequest
): AiVaultPrepareSessionResumeRequest {
  if (!('copyCommandOnly' in args)) {
    return args
  }
  const { agent, filePath, executionHostId, copyCommandOnly } = args
  return { agent, filePath, executionHostId, copyCommandOnly }
}

export type AiVaultPrepareSessionResumeResult = {
  useRealCodexHome: boolean
  /** Answers a chat folder request; without `movedTo` the folder didn't move. Older hosts have none. */
  chatFolder?: { movedTo?: AiVaultSessionMovedTo | null }
  cliForkSource?: AiVaultChatForkSource
  // Cross-account hardlinks share rollouts: the host repins to the selected home. Absent/older-host replies retain the session's home.
  substituteCodexHome?: string
  /** What this host runs for the session when the agent's default command is not installed; older hosts omit it. */
  installedAgentCommand?: string
  /** Chat-made fork identity and actual launch agent (opencode2 chats run opencode); older hosts omit it and make no copy. */
  forkedSession?: AiVaultConversationCopy & { agent: AiVaultAgent }
}

export type AiVaultSessionResumePreparation = (
  args: AiVaultPrepareSessionResumeArgs
) => Promise<AiVaultPrepareSessionResumeResult>

export function isLegacySharedCodexHome(codexHome: string | null): boolean {
  if (!codexHome) {
    return false
  }
  const segments = codexHome.split(/[\\/]/).filter(Boolean)
  return segments.at(-2) === 'codex-runtime-home' && segments.at(-1) === 'home'
}

/** Matches the managed `codex-accounts/<id>/home` layout, mirroring the AI Vault scan-root shape check. */
export function isPerAccountManagedCodexHome(codexHome: string | null): boolean {
  if (!codexHome) {
    return false
  }
  const segments = codexHome.split(/[\\/]/).filter(Boolean)
  return segments.at(-3) === 'codex-accounts' && segments.at(-1) === 'home'
}

export function aiVaultSessionNeedsResumePreparation(
  session: Pick<AiVaultSession, 'agent' | 'codexHome' | 'executionHostId'>
): boolean {
  if (session.agent !== 'codex') {
    return false
  }
  if (isLegacySharedCodexHome(session.codexHome)) {
    return true
  }
  // Only local sessions may repin from this client’s account selection; remote sessions retain their recorded home.
  return (
    isPerAccountManagedCodexHome(session.codexHome) &&
    (!session.executionHostId || session.executionHostId === LOCAL_EXECUTION_HOST_ID)
  )
}

/** What a terminal resume asks the host to prepare: a Codex home only where the session needs one
 *  readied; the host checks who owns the session either way. Desktop and plugin resumes share it. */
export function aiVaultTerminalResumeRequest(
  args: AiVaultPrepareSessionResumeArgs
): AiVaultPrepareSessionResumeArgs {
  return aiVaultSessionNeedsResumePreparation(args) ? args : { ...args, codexHome: null }
}

/** The host's answer as a terminal resume applies it; a malformed one refuses the resume. */
export function aiVaultTerminalResumeResult(
  args: AiVaultPrepareSessionResumeArgs,
  result: AiVaultPrepareSessionResumeResult | null | undefined
): AiVaultPrepareSessionResumeResult {
  if (
    typeof result?.useRealCodexHome !== 'boolean' ||
    (result.substituteCodexHome !== undefined && typeof result.substituteCodexHome !== 'string') ||
    (result.installedAgentCommand !== undefined && typeof result.installedAgentCommand !== 'string')
  ) {
    throw new Error('Invalid aiVault.prepareSessionResume response')
  }
  // Why: old desktop resumes kept the recorded home for sessions that need no readying.
  return aiVaultSessionNeedsResumePreparation(args)
    ? result
    : {
        useRealCodexHome: false,
        ...(result.installedAgentCommand
          ? { installedAgentCommand: result.installedAgentCommand }
          : {})
      }
}

/** The session with its host's answer applied: the installed command, or the Codex home it resumes in (null
 *  for the system home, the selected account's when the host repinned it, else the recorded one). */
export function aiVaultSessionAfterResumePreparation<
  S extends Pick<AiVaultSession, 'codexHome' | 'installedAgentCommand'>
>(session: S, result: AiVaultPrepareSessionResumeResult): S {
  if (result.installedAgentCommand) {
    return { ...session, installedAgentCommand: result.installedAgentCommand }
  }
  if (result.useRealCodexHome) {
    return { ...session, codexHome: null }
  }
  if (result.substituteCodexHome) {
    return { ...session, codexHome: result.substituteCodexHome }
  }
  return session
}
