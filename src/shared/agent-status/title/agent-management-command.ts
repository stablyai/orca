import { getAgentLaunchExecutableName } from '../../agent-launch/startup/agent-command-line-intent'
import type { TerminalAgent } from '../identity/terminal-agent'
import { classifyClaudeArgv } from './claude-cli-argv-classification'
import { NON_SESSION_SUBCOMMANDS } from './claude-cli-option-grammar'

/** Commands from each CLI's own `--help` that never open its interactive screen; not listed means the
 *  agent keeps its logo. A typed line needs its first word here, a title the whole entry, hence both
 *  `gateway` and `gateway status`. Claude's typed lines use its grammar instead, which reads options
 *  before the subcommand; for a title that is too lenient, as any words may follow (`mcp server idea`). */
const MANAGEMENT_COMMANDS: Partial<Record<TerminalAgent, ReadonlySet<string>>> = {
  // OpenClaw 2026.12.21-beta.2
  openclaw: new Set([
    '--help',
    '-h',
    '--version',
    '-V',
    'channels',
    'channels list',
    'channels status',
    'config',
    'cron',
    'cron list',
    'cron status',
    'daemon',
    'devices',
    'doctor',
    'gateway',
    'gateway restart',
    'gateway run',
    'gateway start',
    'gateway status',
    'gateway stop',
    'health',
    'logs',
    'mcp',
    'mcp list',
    'models',
    'models list',
    'models status',
    'node',
    'nodes',
    'pairing',
    'plugins',
    'plugins list',
    'security',
    'sessions',
    'skills',
    'skills list',
    'status',
    'uninstall',
    'update'
  ]),
  // Codex CLI 0.180.0
  codex: new Set([
    '--help',
    '-h',
    '--version',
    '-V',
    'app-server',
    'completion',
    'doctor',
    'features',
    'features list',
    'login',
    'login status',
    'logout',
    'mcp',
    'mcp list',
    'plugin',
    'update'
  ]),
  claude: new Set([
    '--help',
    '-h',
    '--version',
    '-v',
    ...NON_SESSION_SUBCOMMANDS,
    'auth status',
    'mcp list',
    'plugin list'
  ])
}

function agentAndArgs(line: string): { agent: TerminalAgent; args: string[] } | null {
  // A quote can hold a prompt, and an operator can start a session after the management command.
  if (/["'`|<>;&$()]/.test(line)) {
    return null
  }
  const [executable, ...args] = line.trim().split(/\s+/)
  const name = getAgentLaunchExecutableName(executable)
  const agent = (['openclaw', 'codex', 'claude'] as const).find((known) => known === name)
  return agent && args.length > 0 ? { agent, args } : null
}

/** The agent whose management or info command this typed line runs (`openclaw logs --follow`). */
export function agentOfManagementCommand(commandLine: string): TerminalAgent | null {
  const command = agentAndArgs(commandLine)
  if (!command) {
    return null
  }
  const { agent, args } = command
  if (agent === 'claude') {
    const kind = classifyClaudeArgv(args)
    return kind === 'informational' || kind === 'non-session-subcommand' ? agent : null
  }
  // An info flag only counts alone; a subcommand counts whatever follows it.
  return MANAGEMENT_COMMANDS[agent]?.has(args[0]) && (args.length === 1 || !args[0].startsWith('-'))
    ? agent
    : null
}

/** The same for a title. An agent may title its tab with its task (`codex login page redesign`), so
 *  the title must be one listed command, with nothing but options after it. */
export function agentOfManagementTitle(title: string): TerminalAgent | null {
  const command = agentAndArgs(title)
  if (!command) {
    return null
  }
  const { agent, args } = command
  const firstOption = args.findIndex((arg, index) => index > 0 && arg.startsWith('-'))
  const words = firstOption === -1 ? args : args.slice(0, firstOption)
  const options = args.slice(words.length)
  return MANAGEMENT_COMMANDS[agent]?.has(words.join(' ')) &&
    options.every((option) => /^--?[a-z]/i.test(option))
    ? agent
    : null
}
