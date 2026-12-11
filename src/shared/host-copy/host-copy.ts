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
  skillSourceClaudePlugins: 'Claude plugins'
} as const

export type HostCopyCode = keyof typeof HOST_COPY

export type SkillSourceLabelCode = Extract<HostCopyCode, `skillSource${string}`>

/** A skill source label: English for every reader, plus the code and params newer readers translate. */
export function skillSourceLabel(
  code: SkillSourceLabelCode,
  params: Record<string, string> = {}
): { label: string; labelCode: SkillSourceLabelCode; labelParams?: Record<string, string> } {
  const label = HOST_COPY[code].replace(
    /\{\{(\w+)\}\}/g,
    (slot, name: string) => params[name] ?? slot
  )
  return Object.keys(params).length > 0
    ? { label, labelCode: code, labelParams: params }
    : { label, labelCode: code }
}
