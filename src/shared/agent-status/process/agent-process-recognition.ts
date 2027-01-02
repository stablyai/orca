import {
  getTuiAgentDetectCommands,
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../agent-launch/catalog/tui-agent-config'
import { EXACT_NODE_ENTRYPOINT_IDENTITIES } from './agent-node-entrypoint-identities'
import { NODE_PACKAGE_SCRIPT_ENTRYPOINTS } from './agent-node-package-entrypoints'
import type { AgentType } from '../contracts/agent-status-types'
import type { TerminalAgent } from '../identity/terminal-agent'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { filterHeadlessOneShotAgentCommand } from './agent-headless-command'
import { getFirstCommandToken } from '../../shell/command-resolution/command-token-scanner'
import {
  comparablePath,
  PYTHON_PROCESS_RE,
  scanInterpreterArgv,
  type InterpreterEntrypoint,
  tokenizeCommandLine
} from './agent-command-line-entrypoint'
import { isFreshOmpLaunchCommand } from '../../agent-launch/startup/omp-fresh-launch'
import { unwrapCodexStartupImageCommand } from '../../agent-launch/startup/codex-startup-image-command'
import { isCustomCliAgentId, recognizeCustomCliProcess } from './custom-cli-process-registry'

export type RecognizedAgentProcess = { agent: TerminalAgent; processName: string }

const PROCESS_EXTENSION_RE = /\.(?:exe|cmd|bat|ps1)$/i
const INTERPRETER_SCRIPT_EXTENSION_RE = /\.(?:js|mjs|cjs)$/i
const PYTHON_SCRIPT_EXTENSION_RE = /\.(?:py|pyw)$/i

function normalizeProcessName(
  processName: string | null | undefined,
  options: { stripInterpreterScriptExtension?: boolean } = {}
): string {
  if (!processName) {
    return ''
  }
  const unquoted = processName.trim().replace(/^["']|["']$/g, '')
  const basename = unquoted.split(/[\\/]/).pop() ?? unquoted
  const withoutProcessExtension = basename.toLowerCase().replace(PROCESS_EXTENSION_RE, '')
  if (options.stripInterpreterScriptExtension === true) {
    return withoutProcessExtension.replace(INTERPRETER_SCRIPT_EXTENSION_RE, '')
  }
  return withoutProcessExtension
}

const FOREGROUND_AGENT_WRAPPER_PROCESS_NAMES = new Set(['node', 'python', 'python3'])
const PYTHON_SCRIPT_ENTRYPOINT_DIRECTORIES = ['/bin/', '/scripts/', '/site-packages/']

const PROCESS_TO_AGENT = new Map<string, TerminalAgent>([
  ['dsb', 'dsb'],
  ['deepseek-build', 'dsb'],
  ['deepseek-build-agent', 'dsb']
])
const AGENT_TYPE_IDS = new Set<string>(['dsb'])

for (const [agent, config] of Object.entries(TUI_AGENT_CONFIG)) {
  if (!isTuiAgent(agent)) {
    continue
  }
  AGENT_TYPE_IDS.add(agent)
  for (const candidate of [
    config.expectedProcess,
    ...getTuiAgentDetectCommands(config),
    getFirstCommandToken(config.launchCmd)
  ]) {
    const normalized = normalizeProcessName(candidate)
    // claude-agent-teams wraps real claude; wrapper config must not overwrite its canonical foreground ownership.
    if (normalized && !PROCESS_TO_AGENT.has(normalized)) {
      PROCESS_TO_AGENT.set(normalized, agent)
    }
  }
}

function agentForNormalizedProcess(normalized: string): TerminalAgent | undefined {
  const exact = PROCESS_TO_AGENT.get(normalized)
  if (exact) {
    return exact
  }
  // node-pty may report Codex's packaged platform binary rather than its launch command.
  if (normalized.startsWith('codex-')) {
    return PROCESS_TO_AGENT.get('codex')
  }
  // Qoder's launcher resolves to a versioned native binary.
  if (/^(?:qoderclicn|qodercn)-\d/.test(normalized)) {
    return PROCESS_TO_AGENT.get('qoderclicn')
  }
  if (/^qodercli-\d/.test(normalized)) {
    return PROCESS_TO_AGENT.get('qodercli')
  }
  if (normalized.startsWith('grok-')) {
    return PROCESS_TO_AGENT.get('grok')
  }
  // Jcode's Linux release wraps `jcode` around jcode-linux-<arch>.bin; raw release binaries keep the platform name.
  if (/^jcode-(?:linux|macos|freebsd|windows)-(?:x86_64|aarch64)(?:\.bin)?$/.test(normalized)) {
    return PROCESS_TO_AGENT.get('jcode')
  }
  // Muse execs a versioned muse-bin binary; this prefix also covers truncated comm without matching unrelated muse-* tools.
  if (normalized.startsWith('muse-bin-')) {
    return PROCESS_TO_AGENT.get('muse')
  }
  return undefined
}

function recognizedAgentForProcess(normalized: string): RecognizedAgentProcess | null {
  const agent = agentForNormalizedProcess(normalized)
  return agent ? { agent, processName: normalized } : null
}

function recognizeNodeScriptEntrypoint(token: string): RecognizedAgentProcess | null {
  const path = comparablePath(token)
  for (const identity of EXACT_NODE_ENTRYPOINT_IDENTITIES) {
    if (identity.pattern.test(path)) {
      return { agent: identity.agent, processName: identity.processName }
    }
  }
  const normalized = normalizeProcessName(token, { stripInterpreterScriptExtension: true })
  const markers = NODE_PACKAGE_SCRIPT_ENTRYPOINTS[normalized]
  if (!markers) {
    return null
  }
  if (!markers.some((marker) => path.includes(marker))) {
    return null
  }
  return recognizedAgentForProcess(normalized)
}

function recognizePythonModule(
  moduleName: string | null | undefined
): RecognizedAgentProcess | null {
  if (!moduleName || moduleName.startsWith('-')) {
    return null
  }
  const normalized = moduleName.split('.', 1)[0]?.toLowerCase() ?? ''
  return recognizedAgentForProcess(normalized)
}

function recognizePythonScriptEntrypoint(token: string): RecognizedAgentProcess | null {
  const path = comparablePath(token)
  if (!PYTHON_SCRIPT_EXTENSION_RE.test(path)) {
    return null
  }
  if (!PYTHON_SCRIPT_ENTRYPOINT_DIRECTORIES.some((marker) => path.includes(marker))) {
    return null
  }
  const basename = path.split('/').pop() ?? ''
  const normalized = basename.replace(PYTHON_SCRIPT_EXTENSION_RE, '')
  return recognizedAgentForProcess(normalized)
}

function recognizePythonEntrypoint({
  token,
  pythonModule
}: InterpreterEntrypoint): RecognizedAgentProcess | null {
  if (pythonModule) {
    return recognizePythonModule(token)
  }
  return recognizeAgentProcess(token) ?? recognizePythonScriptEntrypoint(token)
}

// Hermes' installed launcher execs `python -I -c '<bootstrap>'` (hermes_cli/_launchers.py), so argv names no hermes entrypoint.
function isHermesInlineBootstrap(
  tokens: readonly string[],
  firstNormalized: string,
  sourceIndex: number
): boolean {
  return (
    PYTHON_PROCESS_RE.test(firstNormalized) &&
    /\bimport hermes_bootstrap\b/.test(tokens.slice(sourceIndex).join(' '))
  )
}

// Muse's versioned binary needs a scoped prefix match; generic suffix matching would misclassify names such as ante-obsidian.
export function isExpectedAgentProcess(
  processName: string | null | undefined,
  expectedProcess: string
): boolean {
  const normalizedProcess = normalizeProcessName(processName)
  const normalizedExpected = normalizeProcessName(expectedProcess)
  if (!normalizedProcess || !normalizedExpected) {
    return false
  }
  return (
    normalizedProcess === normalizedExpected ||
    normalizedProcess.startsWith(`${normalizedExpected}.`) ||
    (['qoderclicn', 'qodercn'].includes(normalizedExpected) &&
      /^(?:qoderclicn|qodercn)(?:-\d.*)?$/.test(normalizedProcess)) ||
    (['qoder', 'qodercli'].includes(normalizedExpected) &&
      /^(?:qoder|qodercli(?:-\d.*)?)$/.test(normalizedProcess)) ||
    (normalizedExpected === 'muse' && normalizedProcess.startsWith('muse-bin-')) ||
    (normalizedExpected === 'jcode' && agentForNormalizedProcess(normalizedProcess) === 'jcode')
  )
}

/** Agents whose process names (orca, acli, cn, vibe) also belong to ordinary tools. */
export const GENERIC_PROCESS_NAME_AGENTS: ReadonlySet<TerminalAgent> = new Set([
  'claude-agent-teams',
  'rovo',
  'continue',
  'mistral-vibe'
])

/** Before writing to `agent`: its expectedProcess, or a name it is recognized by (dsh-TUI 0.19 runs as `dsh-tui`, not `dsh`); generic names such as Agent Teams' `orca` launcher prove nothing. */
export function isAgentForegroundProcess(
  processName: string | null | undefined,
  agent: TuiAgent
): boolean {
  return (
    isExpectedAgentProcess(processName, TUI_AGENT_CONFIG[agent].expectedProcess) ||
    (!GENERIC_PROCESS_NAME_AGENTS.has(agent) && recognizeAgentProcess(processName)?.agent === agent)
  )
}

/** The same for an agent known only by name, which may be a custom CLI. */
export function isNamedAgentForeground(
  processName: string | null | undefined,
  agent: string
): boolean {
  return isTuiAgent(agent)
    ? isAgentForegroundProcess(processName, agent)
    : recognizeCustomCliAgentProcess(processName)?.agent === agent
}

export function recognizeAgentProcess(
  processName: string | null | undefined
): RecognizedAgentProcess | null {
  const normalized = normalizeProcessName(processName)
  return recognizedAgentForProcess(normalized)
}

export function recognizeCustomCliAgentProcess(
  processName: string | null | undefined
): { agent: string; processName: string } | null {
  const normalized = normalizeProcessName(processName)
  if (!normalized) {
    return null
  }
  const agent = recognizeCustomCliProcess(normalized)
  return agent ? { agent, processName: normalized } : null
}

const QODER_IDE_ARGUMENT_RE =
  /^(?:ide|chat|serve-web|tunnel|(?:~|\.{1,2})(?:[\\/]\S*)?|[\\/](?:[^\s\\/]*[\\/]\S*)?|[A-Za-z]:[\\/]\S*|(?![-@]|[A-Za-z][\w+.-]*:\/\/)[!-.0-[\]-~]+[\\/][!-~]*)$/
const QODER_IDE_LONE_ARGUMENT_RE = /^[\w.$][\w.$-]*$/

// Qoder's dispatcher opens the IDE for these subcommands and existing paths, else runs a CLI prompt; a lone bare word is ambiguous and read as a folder.
function isQoderIdeLaunch(
  recognized: RecognizedAgentProcess | null,
  tokens: string[],
  argIndex: number
): boolean {
  const argument = tokens[argIndex] ?? ''
  return (
    /^(?:qoder|qodercn)$/.test(recognized?.processName ?? '') &&
    (QODER_IDE_ARGUMENT_RE.test(argument) ||
      (tokens.length === argIndex + 1 && QODER_IDE_LONE_ARGUMENT_RE.test(argument)))
  )
}

export function recognizeAgentProcessFromCommandLine(
  commandLine: string | null | undefined,
  // TUI status/shadows exclude headless one-shots; non-interactivity guards include them because they cannot answer prompts.
  options?: { includeHeadlessOneShot?: boolean; ownsForegroundGroup?: () => boolean }
): RecognizedAgentProcess | null {
  if (!commandLine) {
    return null
  }
  if (isFreshOmpLaunchCommand(commandLine)) {
    return recognizedAgentForProcess('omp')
  }
  const keep = options?.includeHeadlessOneShot === true
  const commandTokens = tokenizeCommandLine(unwrapCodexStartupImageCommand(commandLine))
  // Shell-agnostic: only PowerShell's call operator starts a line with a lone `&`.
  const tokens = commandTokens[0] === '&' ? commandTokens.slice(1) : commandTokens
  const firstNormalized = normalizeProcessName(tokens[0])
  let direct = recognizedAgentForProcess(firstNormalized)
  // A native install can exec its numeric target. Only a live terminal group can prove ownership.
  if (
    !direct &&
    options?.ownsForegroundGroup &&
    /^\/(?:[^/]+\/)*\.local\/share\/claude\/versions\/\d+\.\d+\.\d+$/.test(tokens[0]) &&
    options.ownsForegroundGroup()
  ) {
    direct = recognizedAgentForProcess('claude')
  }
  if (isQoderIdeLaunch(direct, tokens, 1)) {
    return null
  }
  // Why: the generic Orca CLI is not an agent; only this subcommand launches its TUI mode.
  if (direct?.agent === 'claude-agent-teams' && tokens[1]?.toLowerCase() !== 'claude-teams') {
    direct = null
  }
  const directRecognition = keep ? direct : filterHeadlessOneShotAgentCommand(direct, tokens)
  if (directRecognition) {
    return directRecognition
  }
  if (firstNormalized === 'bun') {
    return recognizeBunLaunchedAgent(tokens, keep)
  }
  const entrypoint = scanInterpreterArgv(tokens, firstNormalized)
  if (!entrypoint) {
    return null
  }
  if ('inlineSourceIndex' in entrypoint) {
    return isHermesInlineBootstrap(tokens, firstNormalized, entrypoint.inlineSourceIndex)
      ? recognizedAgentForProcess('hermes')
      : null
  }
  const viaEntrypoint = PYTHON_PROCESS_RE.test(firstNormalized)
    ? recognizePythonEntrypoint(entrypoint)
    : (recognizeAgentProcess(entrypoint.token) ?? recognizeNodeScriptEntrypoint(entrypoint.token))
  const entrypointArg = tokens[entrypoint.index + 1]
  // npm's Node dispatcher outlives its unrecognized CLI child, and ps drops the prompt's quotes, so its row must stay the agent.
  if (firstNormalized !== 'node' && isQoderIdeLaunch(viaEntrypoint, tokens, entrypoint.index + 1)) {
    return null
  }
  // Node ZCode re-runs its entrypoint as `__zcode-plugin-host <server.js>` to serve plugin MCP; those children are not the TUI.
  if (viaEntrypoint?.agent === 'zcode' && entrypointArg === '__zcode-plugin-host') {
    return null
  }
  if (
    viaEntrypoint?.agent === 'claude-agent-teams' &&
    entrypointArg?.toLowerCase() !== 'claude-teams'
  ) {
    return null
  }
  return keep
    ? viaEntrypoint
    : filterHeadlessOneShotAgentCommand(viaEntrypoint, tokens.slice(entrypoint.index))
}
/** Only Gajae Code's npm and Bun bin names Bun; another agent's launch through it is read as before.
 *  Bun takes Node's options. */
function recognizeBunLaunchedAgent(
  tokens: readonly string[],
  includeHeadlessOneShot: boolean
): RecognizedAgentProcess | null {
  const entrypoint = scanInterpreterArgv(tokens, 'node')
  if (!entrypoint || 'inlineSourceIndex' in entrypoint) {
    return null
  }
  const found =
    recognizeAgentProcess(entrypoint.token) ?? recognizeNodeScriptEntrypoint(entrypoint.token)
  if (found?.agent !== 'gajae-code') {
    return null
  }
  return includeHeadlessOneShot
    ? found
    : filterHeadlessOneShotAgentCommand(found, tokens.slice(entrypoint.index))
}

/** `agent`: the one expected in front, when the caller knows it. */
export function isAgentForegroundWrapperProcess(
  processName: string | null | undefined,
  agent?: TerminalAgent
): boolean {
  const normalized = normalizeProcessName(processName)
  if (normalized === 'bun') {
    return agent === undefined || agent === 'gajae-code'
  }
  return (
    FOREGROUND_AGENT_WRAPPER_PROCESS_NAMES.has(normalized) || PYTHON_PROCESS_RE.test(normalized)
  )
}

/** True when `processName` is the Node interpreter of an npm-installed agent (npm Codex's `node codex.js` wrapper). */
export function isNodeInterpreterOfAgent(
  processName: string | null | undefined,
  agent: TerminalAgent
): boolean {
  return (
    normalizeProcessName(processName) === 'node' &&
    (agent in NODE_PACKAGE_SCRIPT_ENTRYPOINTS ||
      EXACT_NODE_ENTRYPOINT_IDENTITIES.some((identity) => identity.agent === agent))
  )
}

export function isRecognizedAgentType(agentType: AgentType | null | undefined): boolean {
  if (typeof agentType !== 'string') {
    return false
  }
  const normalized = normalizeProcessName(agentType)
  return (
    AGENT_TYPE_IDS.has(agentType) ||
    isCustomCliAgentId(agentType) ||
    agentForNormalizedProcess(normalized) !== undefined ||
    recognizeCustomCliProcess(normalized) !== null
  )
}
