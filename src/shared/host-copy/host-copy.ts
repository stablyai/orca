import { ANTIGRAVITY_HOST_COPY } from './antigravity-host-copy'

/**
 * English a host builds for another device to show (a phone or a paired desktop). Hosts never
 * localize it: the reader translates by code and falls back to this English, so a host of any
 * version shows the right sentence.
 */
export const HOST_COPY = {
  transcriptUnavailable: 'Transcript unavailable',
  mcpServerRemoved: 'Orca removed this server. Your next message restarts the chat without it.',
  skillSourceRepo: 'Repo {{name}}',
  skillSourceClaudePlugin: 'Claude plugin {{plugin}}',
  skillSourceAntigravityPlugin: 'Antigravity plugin {{plugin}}',
  skillSourceClaudePlugins: 'Claude plugins',
  orcaAccountOrgPolicyInvalid:
    'This device has an invalid organization policy ({{error}}). Contact your IT administrator.',
  orcaAccountOrgNotApproved:
    'This device is managed by your organization. Sign in with an account belonging to an approved organization.',
  ...ANTIGRAVITY_HOST_COPY
} as const

export type HostCopyCode = keyof typeof HOST_COPY

/** A code's English with its params filled in one pass; a missing param keeps its slot. */
export function hostCopyEnglish(code: HostCopyCode, params: Record<string, string> = {}): string {
  return HOST_COPY[code].replace(/\{\{(\w+)\}\}/g, (slot, name: string) =>
    Object.hasOwn(params, name) ? params[name] : slot
  )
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
