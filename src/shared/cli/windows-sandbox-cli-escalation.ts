/** Codex's Windows sandbox account cannot read Orca's install (#49301) or its runtime metadata (#56562),
 *  so its shell cannot run the CLI or reach Orca. `laterCommand` names the command the agent most needs
 *  to keep working, such as worker_done. */
export function windowsSandboxCliEscalationRule(cli: string, laterCommand: string): string {
  return `On Windows, if a sandboxed shell reports \`${cli}\` as not recognized or access denied before Orca itself runs, or \`${cli}\` reports permission denied reading Orca runtime metadata or connecting to Orca, the sandbox cannot reach Orca: re-run that command, and later \`${cli}\` commands including ${laterCommand}, with escalated permissions.`
}

export const ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS = [
  'check',
  'ask',
  'send',
  'task-update',
  'reply'
] as const

/** Antigravity's terminal sandbox blocks Orca runtime metadata/socket access (#55341); keep the bypass list closed. */
export function antigravityOrchestrationSandboxBypassRule(
  cli: string,
  commands: readonly string[] = ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS
): string {
  const list = commands.map((command) => `\`${command}\``).join(', ')
  return `Run only these \`${cli} orchestration\` commands (${list}) with the terminal sandbox bypassed (\`BypassSandbox: true\`); Antigravity's sandbox blocks Orca runtime access.`
}
