/** How "Use chat agent" names a chat of this agent: skipped, natively by the agent, or through
 *  the Chat name CLI recipe, the only path that runs its saved Model and Effort. `'cli'` is the
 *  fallback for any other id, so a caller without a real chat must first check the agent has one. */
export type ChatAgentNamingPath = 'skipped' | 'native' | 'cli'

// These save every CLI run, so a naming run would sit in the user's own history.
const SKIPPED = new Set([
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'kiro',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'minimax-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'mistral-vibe',
  'dsh',
  'qoder-cn'
])
const NATIVE = new Set(['grok', 'antigravity', 'muse', 'zcode'])

export function chatAgentNamingPath(agent: string): ChatAgentNamingPath {
  return SKIPPED.has(agent) ? 'skipped' : NATIVE.has(agent) ? 'native' : 'cli'
}
