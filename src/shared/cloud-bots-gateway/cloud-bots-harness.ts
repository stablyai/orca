// The agent CLI a cloud bot runs (its policy's harness, DESIGN 13.20), named the same way in the CLI
// and on mobile. Claude Code and Codex are both available at launch; an agent this client doesn't
// know yet is shown by its id rather than hidden.

const AGENT_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  codex: 'Codex'
}

export function harnessAgentName(agent: string): string {
  return AGENT_NAMES[agent] ?? agent
}

/** "Codex · gpt-5.5 · high", from the policy's harness; the model is the server's string as is. */
export function harnessLine(harness: { agent: string; model: string; effort?: string }): string {
  return [harnessAgentName(harness.agent), harness.model, harness.effort]
    .filter(Boolean)
    .join(' · ')
}
