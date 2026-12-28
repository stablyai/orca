import { findOptionOccurrence } from '../../../cli/command-option-occurrence'
import { OMP_LAUNCH_REQUIRED_VALUES } from '../../../agent-launch/permissions/omp-launch-option-names'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import { optionCatalogAgent } from '../option-catalog-agent'

const CLAUDE_FAMILY_REQUIRED_VALUE_OPTIONS = [
  '--add-dir',
  '--agent',
  '--agents',
  '--allowedTools',
  '--allowed-tools',
  '--append-system-prompt',
  '--append-system-prompt-file',
  '--betas',
  '--debug-file',
  '--disallowedTools',
  '--disallowed-tools',
  '--effort',
  '--fallback-model',
  '--file',
  '--input-format',
  '--json-schema',
  '--max-budget-usd',
  '--mcp-config',
  '--model',
  '-n',
  '--name',
  '--output-format',
  '--permission-mode',
  '--permission-prompt-tool',
  '--plugin-dir',
  '--prefill',
  '--session-id',
  '--setting-sources',
  '--settings',
  '--system-prompt',
  '--system-prompt-file',
  '--tools'
]

// Required values consume dash-leading text; boolean and optional-valued options are excluded.
// Codex (clap) and OpenCode (yargs) never take a dash-leading value, so they have no entry.
const AGENT_REQUIRED_VALUE_OPTIONS: Partial<Record<AgentType, readonly string[]>> = {
  // Claude 2.1.358 names each of these when it is given last (`argument missing`), hidden ones included.
  claude: [
    ...CLAUDE_FAMILY_REQUIRED_VALUE_OPTIONS,
    '--advisor',
    '--agent-color',
    '--agent-id',
    '--agent-name',
    '--agent-type',
    '--append-subagent-system-prompt',
    '--append-subagent-system-prompt-file',
    '--attach-serve',
    '--autocompact',
    '--channels',
    '--checkout-stand-in',
    '--client-data-url',
    '--correlation-id',
    '--dangerously-load-development-channels',
    '--deep-link-cwd-b64',
    '--deep-link-last-fetch',
    '--deep-link-repo',
    '--environment',
    '--fast-mode',
    '--forward-home-settings',
    '--inherit-permission-mode',
    '--initialize-fields',
    '--instruction-dirs',
    '--launch-model-request',
    '--lead-shell-folder',
    '--lead-verify-key',
    '--managed-settings',
    '--max-thinking-tokens',
    '--max-turns',
    '--messaging-socket-path',
    '--on-branch',
    '--parent-session-id',
    '--permission-prompts',
    '--plan-mode-instructions',
    '--plugin-dir-no-mcp',
    '--plugin-url',
    '--prefill-b64',
    '--proactivity',
    '--project-config-root',
    '--ref',
    '--remote-control-session-name-prefix',
    '--resume-drops-turn',
    '--resume-session-at',
    '--rewind-files',
    '--runner-declares',
    '--sdk-url',
    '--session-began-as-copy',
    '--system-prompt-snapshot',
    '--task-budget',
    '--team-name',
    '--teammate-mode',
    '--thinking',
    '--thinking-display',
    '--tree-ready-file',
    '--watch-artifact'
  ],
  // OpenClaude 0.39.1 src/main.tsx; a listed switch would hide a following --yolo from the full-access block.
  openclaude: [
    ...CLAUDE_FAMILY_REQUIRED_VALUE_OPTIONS,
    '--advisor',
    '--agent-color',
    '--agent-id',
    '--agent-name',
    '--agent-type',
    '--channels',
    '--dangerously-load-development-channels',
    '--deep-link-last-fetch',
    '--deep-link-repo',
    '--heartbeat',
    '--max-thinking-tokens',
    '--max-turns',
    '--parent-session-id',
    '--provider',
    '--provider-env-file',
    '--resume-session-at',
    '--rewind-files',
    '--sdk-url',
    '--task-budget',
    '--team-name',
    '--teammate-mode',
    '--thinking',
    '--workload'
  ],
  // Pi 1.12.0 parseArgs (dist/cli/args.js) and --agent-dir; --mode, --use-theme, --tui-mode refuse dash-leading values.
  pi: [
    '--provider',
    '--model',
    '--api-key',
    '--system-prompt',
    '--append-system-prompt',
    '--name',
    '-n',
    '--session',
    '--session-id',
    '--fork',
    '--session-dir',
    '--agent-dir',
    '--models',
    '--tools',
    '-t',
    '--exclude-tools',
    '-xt',
    '--thinking',
    '--export',
    '--extension',
    '-e',
    '--skill',
    '--prompt-template',
    '--theme'
  ],
  // OMP 19.8.14 src/cli/flag-tables.ts consumes dash-leading values for these string flags.
  omp: OMP_LAUNCH_REQUIRED_VALUES,
  cursor: [
    '--api-key',
    '-H',
    '--header',
    '-e',
    '--endpoint',
    '--output-format',
    '--mode',
    '--model',
    '--sandbox',
    '--workspace',
    '--add-dir',
    '--plugin-dir',
    '--worktree-base'
  ],
  // Go flags accept single- and double-dash spellings and always consume the next token for non-bool flags.
  antigravity: [
    '-add-dir',
    '--add-dir',
    '-agent',
    '--agent',
    '-conversation',
    '--conversation',
    '-effort',
    '--effort',
    '-hub-port',
    '--hub-port',
    '-i',
    '--i',
    '-input-format',
    '--input-format',
    '-json-schema',
    '--json-schema',
    '-log-file',
    '--log-file',
    '-mode',
    '--mode',
    '-model',
    '--model',
    '-output-format',
    '--output-format',
    '-p',
    '--p',
    '-print',
    '--print',
    '-print-timeout',
    '--print-timeout',
    '-project',
    '--project',
    '-prompt',
    '--prompt',
    '-prompt-interactive',
    '--prompt-interactive',
    '-r',
    '--r',
    '-resume',
    '--resume',
    '-settings',
    '--settings'
  ]
}

export function agentArgTerminatorIndex(
  agent: AgentType,
  tokens: readonly string[],
  startIndex = 0
): number {
  return (
    findOptionOccurrence(tokens, ['--'], false, agentRequiredValueOptions(agent), startIndex)
      ?.index ?? tokens.length
  )
}

export function insertBeforeAgentArgTerminator(
  agent: AgentType,
  tokens: readonly string[],
  inserted: readonly string[]
): string[] {
  const terminator = agentArgTerminatorIndex(agent, tokens)
  return [...tokens.slice(0, terminator), ...inserted, ...tokens.slice(terminator)]
}

export function agentArgOptionTokens(tokens: readonly string[]): readonly string[] {
  const terminator = tokens.indexOf('--')
  return terminator === -1 ? tokens : tokens.slice(0, terminator)
}

/** Removes each occurrence before `--`, or only those whose value `matchesValue` accepts. */
export function removeAgentArgOption(
  agent: AgentType,
  tokens: readonly string[],
  aliases: readonly string[],
  matchesValue: (value: string | undefined) => boolean = () => true,
  takesValue: boolean | 'required' = true
): string[] {
  const kept: string[] = []
  const required = agentRequiredValueOptions(agent)
  let cursor = 0
  let found = findOptionOccurrence(tokens, aliases, true, required, cursor, takesValue)
  while (found) {
    const end = found.index + found.consumed
    const keptEnd = matchesValue(found.value) ? found.index : end
    for (let index = cursor; index < keptEnd; index += 1) {
      kept.push(tokens[index])
    }
    cursor = end
    found = findOptionOccurrence(tokens, aliases, true, required, cursor, takesValue)
  }
  for (let index = cursor; index < tokens.length; index += 1) {
    kept.push(tokens[index])
  }
  return kept
}

/** Shared required-operand facts for terminal parsing, including CLI-sharing teams. */
export function agentRequiredValueOptions(agent: string): readonly string[] {
  const value: unknown = Object.getOwnPropertyDescriptor(
    AGENT_REQUIRED_VALUE_OPTIONS,
    optionCatalogAgent(agent)
  )?.value
  return Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
    ? value
    : []
}
