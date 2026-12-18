import { ANTIGRAVITY_HOST_COPY } from './antigravity-host-copy'
import { GOOGLE_HOST_COPY } from './google-host-copy'

/**
 * English a host builds for another device to show (a phone or a paired desktop). Hosts never
 * localize it: the reader translates by code and falls back to this English, so a host of any
 * version shows the right sentence.
 */
export const HOST_COPY = {
  transcriptUnavailable: 'Transcript unavailable',
  mcpServerRemoved: 'Orca removed this server. Your next message restarts the chat without it.',
  mcpSettingSaved: 'The setting was saved. Refresh the server list to check its status. {{detail}}',
  mcpSourceSettingSaved:
    'Codex saved the setting in the source profile. Use the server switch again to apply it to this chat. {{detail}}',
  claudeUnrenderableContent: 'Claude sent content Orca cannot display yet',
  commandNotStarted: 'The command has not started yet.',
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
  gitAmInProgress: 'Finish or abort the git am in progress before committing.',
  noMergeInProgress: 'There is no merge in progress.',
  rebaseStateChanged: 'Rebase state changed while checking.',
  ...ANTIGRAVITY_HOST_COPY,
  ...GOOGLE_HOST_COPY
} as const

export type HostCopyCode = keyof typeof HOST_COPY

export type McpSaveNotice = {
  code: Extract<HostCopyCode, 'mcpSettingSaved' | 'mcpSourceSettingSaved'>
  detail: string
}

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
