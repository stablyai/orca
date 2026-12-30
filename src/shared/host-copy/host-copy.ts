import { ACCOUNT_SIGN_IN_HOST_COPY } from './account-sign-in-host-copy'
import { ANTIGRAVITY_HOST_COPY } from './antigravity-host-copy'
import { BRANCH_SWITCH_HOST_COPY } from './branch-switch-host-copy'
import { GOOGLE_HOST_COPY } from './google-host-copy'
import { TOOL_INPUT_HOST_COPY } from './tool-input-host-copy'

/**
 * English a host builds for another device to show (a phone or a paired desktop). Hosts never
 * localize it: the reader translates by code and falls back to this English, so a host of any
 * version shows the right sentence.
 */
export const HOST_COPY = {
  transcriptUnavailable: 'Transcript unavailable',
  gitLabJobTraceHeadOmitted:
    '[Earlier log output omitted: this job log is too large to load in full.]',
  mcpServerRemoved: 'Orca removed this server. Your next message restarts the chat without it.',
  claudeUnrenderableContent: 'Claude sent content Orca cannot display yet',
  commandNotStarted: 'The command has not started yet.',
  chatCopyNoConversation: 'This chat has no saved conversation to copy.',
  chatCopySaveUnconfirmed:
    'Could not confirm this conversation was saved. Try again after the agent responds.',
  chatCopyNotOnHost: 'This chat has no saved conversation available on this host.',
  chatCopyAfterRewind: 'Send a message after rewinding this chat, then open it in a terminal.',
  piDialogTooLarge:
    'Pi requested a dialog that was too large or exceeded the open dialog limit, so Orca cancelled it.',
  skillSourceRepo: 'Repo {{name}}',
  skillSourceClaudePlugin: 'Claude plugin {{plugin}}',
  skillSourceAntigravityPlugin: 'Antigravity plugin {{plugin}}',
  skillSourceClaudePlugins: 'Claude plugins',
  orcaAccountCertificateFailed:
    'Orca couldn’t verify the sign-in server’s certificate ({{code}}). Check your network or proxy settings.',
  orcaAccountOrgPolicyInvalid:
    'This device has an invalid organization policy ({{error}}). Contact your IT administrator.',
  orcaAccountOrgNotApproved:
    'This device is managed by your organization. Sign in with an account belonging to an approved organization.',
  claudeLoginAlreadyUsed:
    'You signed in as {{login}}, which another Claude account already uses. Sign in again as {{account}}.',
  claudeLoginMismatch:
    'You signed in as {{login}}, not {{account}}. Sign in again as {{account}}, or add it as a new account.',
  claudeAccountAlreadyAdded: 'This Claude account is already added.',
  folderInaccessible: 'Cannot access folder: {{path}}. Check its permissions and try again.',
  kimiHookHandEdited:
    'Could not safely update a hand-edited Orca hook. Check its [[hooks]] table in config.toml.',
  kimiHookUnfinishedConfig:
    'Could not verify Kimi hooks. Close the unfinished string or array in config.toml and try again.',
  gitAmInProgress: 'Finish or abort the git am in progress before committing.',
  noMergeInProgress: 'There is no merge in progress.',
  rebaseStateChanged: 'Rebase state changed while checking.',
  workspacePortInvalidTarget: 'Invalid process or port.',
  workspacePortCannotStopSelf: 'Orca cannot stop its own process.',
  workspacePortOwnershipTimeout: 'Port ownership verification timed out. Rescan and try again.',
  workspacePortNotListening: 'The port is no longer listening.',
  workspacePortLocalOwnedOnly: 'Only workspace-owned local processes can be stopped here.',
  workspacePortOwnershipChanged: 'Workspace ownership changed. Rescan before stopping the process.',
  workspacePortStopFailed: 'Failed to stop the process.',
  workspacePortHostMismatch:
    'This port was found on a different host than the workspace runs on. Rescan first.',
  workspacePortSshStopUnsupported: 'Stopping processes on an SSH host is not supported yet.',
  workspacePortNotOnServer: 'This workspace does not run on this server.',
  ...ACCOUNT_SIGN_IN_HOST_COPY,
  ...ANTIGRAVITY_HOST_COPY,
  ...BRANCH_SWITCH_HOST_COPY,
  ...GOOGLE_HOST_COPY,
  ...TOOL_INPUT_HOST_COPY
} as const

export type HostCopyCode = keyof typeof HOST_COPY

/** A code's English with its params filled in one pass; a missing param keeps its slot. */
export function hostCopyEnglish(code: HostCopyCode, params: Record<string, string> = {}): string {
  return HOST_COPY[code].replace(/\{\{(\w+)\}\}/g, (slot, name: string) =>
    Object.hasOwn(params, name) ? params[name] : slot
  )
}

/** Orca's own git refusals; git's output never carries a code. */
export type GitHostCopyCode = Extract<
  HostCopyCode,
  'gitAmInProgress' | 'noMergeInProgress' | 'rebaseStateChanged'
>

/** Orca's own refusals to stop a workspace port; the OS's message never carries a code. */
export type WorkspacePortHostCopyCode = Extract<HostCopyCode, `workspacePort${string}`>

/** A commit or merge result: `error` stays English for older readers and logs. */
export type GitCommitOutcome = { success: boolean; error?: string; errorCode?: string }

/** Orca's fixed status-row sentences, matched only on the rows that carry them. */
export type HostCopyStatusRowCode = Extract<
  HostCopyCode,
  'claudeUnrenderableContent' | 'piDialogTooLarge'
>

/** Which fixed sentence a status row shows: Claude's unrenderable-content fallback row (it keeps
 *  the provider frame) or Pi's cancelled-dialog warning. Any other row is shown as the host wrote it. */
export function hostCopyStatusRowCode(row: {
  text: string
  tone?: string
  providerFrame?: unknown
}): HostCopyStatusRowCode | null {
  if (row.providerFrame !== undefined && row.text === HOST_COPY.claudeUnrenderableContent) {
    return 'claudeUnrenderableContent'
  }
  return row.tone === 'warning' &&
    row.providerFrame === undefined &&
    row.text === HOST_COPY.piDialogTooLarge
    ? 'piDialogTooLarge'
    : null
}

export type SkillSourceLabelCode = Extract<HostCopyCode, `skillSource${string}`>

/** A skill source label: English for every reader, plus the code and params newer readers translate. */
export function skillSourceLabel(
  code: SkillSourceLabelCode,
  params: Record<string, string> = {}
): { label: string; labelCode: SkillSourceLabelCode; labelParams?: Record<string, string> } {
  const label = hostCopyEnglish(code, params)
  return Object.keys(params).length > 0
    ? { label, labelCode: code, labelParams: params }
    : { label, labelCode: code }
}
