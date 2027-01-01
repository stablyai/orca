import type { TuiAgent } from '../agent-launch/catalog/tui-agent'

export type NativeChatTranscriptAgent =
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'grok'
  | 'muse'
  | 'omp'
  | 'opencode'

/** Agents whose transcripts the native chat view can parse and render. */
export const NATIVE_CHAT_SUPPORTED_AGENT_LIST: readonly TuiAgent[] = [
  'claude',
  'openclaude',
  'openzoo',
  'codex',
  'grok',
  'muse',
  'omp',
  'opencode',
  'opencode2',
  'zcode'
]

export const NATIVE_CHAT_SUPPORTED_AGENTS: ReadonlySet<string> = new Set(
  NATIVE_CHAT_SUPPORTED_AGENT_LIST
)

export function isNativeChatSupportedAgent(agent: string | null | undefined): boolean {
  return agent != null && NATIVE_CHAT_SUPPORTED_AGENTS.has(agent)
}

/** Agents whose Model-A SSH transcript reader is not supported. A hook path alone
 *  does not establish owning-host reads, so OMP remains gated even with metadata. */
export function nativeChatRequiresLocalTranscript(agent: string | null | undefined): boolean {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  return (
    transcriptAgent === 'copilot' ||
    transcriptAgent === 'grok' ||
    transcriptAgent === 'muse' ||
    transcriptAgent === 'omp' ||
    transcriptAgent === 'opencode'
  )
}

/** Selector TUIs require key steps rather than pasted option labels. */
export function shouldStepNativeChatAskAnswer(agent: string | null | undefined): boolean {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  return (
    transcriptAgent === 'claude' ||
    transcriptAgent === 'codex' ||
    transcriptAgent === 'muse' ||
    transcriptAgent === 'opencode'
  )
}

/** OMP's configurable keys and existing checkbox state cannot be replaced through PTY input. */
export function nativeChatAskRequiresTerminal(agent: string | null | undefined): boolean {
  return resolveNativeChatTranscriptAgent(agent) === 'omp'
}

/** OpenCode confirms an interrupt with a second Escape; Claude Code and Codex read Esc-Esc at an idle prompt as rewind. */
export function nativeChatStopSendsSecondEscape(agent: string | null | undefined): boolean {
  return resolveNativeChatTranscriptAgent(agent) === 'opencode'
}

export function resolveNativeChatTranscriptAgent(
  agent: string | null | undefined
): NativeChatTranscriptAgent | null {
  // OpenClaude writes Claude transcripts but retains distinct launch/UI identity.
  // Why: OpenClaude writes the Claude transcript format and layout even though
  // Orca preserves its distinct agent identity for launch and UI behavior;
  // openzoo IS the Claude Code CLI (behind a local proxy), so it shares ~/.claude.
  if (agent === 'claude' || agent === 'openclaude' || agent === 'openzoo') {
    return 'claude'
  }
  if (agent === 'opencode' || agent === 'opencode2' || agent === 'zcode') {
    return 'opencode'
  }
  if (
    agent === 'codex' ||
    agent === 'copilot' ||
    agent === 'grok' ||
    agent === 'muse' ||
    agent === 'omp'
  ) {
    return agent
  }
  return null
}

export function nativeChatApprovalAcceptKey(agent: string | null | undefined): string {
  return resolveNativeChatTranscriptAgent(agent) === 'opencode' ? '\r' : '1'
}
