import { antigravityTranscriptReferencePrompt } from '../../agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { resolveAgentStartupPlanInputs } from '../../agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../agent-launch/startup/tui-agent-startup'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from '../../agent-launch/startup/tui-agent-startup-shell'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { getHostShellForProjectRuntime } from '../../shell/launch/local-windows-terminal-runtime'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { buildAiVaultResumeShellCommand } from './ai-vault-resume-command'
import { normalizeAiVaultResumeFilePath } from './ai-vault-resume-path'
import type { AiVaultResumeLaunchSettings, AiVaultResumeStartup } from './ai-vault-resume-startup'

/** References are fresh launches, so preserve normal model arguments and environment. */
export function buildAntigravityReferenceStartup(args: {
  session: { sessionId: string; filePath?: string; executionHostId?: string | null }
  cwd: string | null
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  isRemote?: boolean
  commandOverride?: string | null
  settings?: AiVaultResumeLaunchSettings | null
}): AiVaultResumeStartup | null {
  const referencePath = normalizeAiVaultResumeFilePath(args.session.filePath?.trim(), args.platform)
  if (!referencePath) {
    return null
  }
  const executionHost = parseExecutionHostId(args.session.executionHostId)
  const isRemote = args.isRemote ?? executionHost?.kind === 'ssh'
  const planInputs = resolveAgentStartupPlanInputs({
    agent: 'antigravity',
    platform: args.platform,
    shell: args.shell,
    isRemote,
    suppressStartupUpdatePrompt: true,
    settings: {
      ...args.settings,
      ...(args.platform === 'win32' && args.settings?.terminalWindowsShell
        ? {
            terminalWindowsShell: getHostShellForProjectRuntime(
              undefined,
              args.settings.terminalWindowsShell
            )
          }
        : {}),
      agentCmdOverrides: {
        ...args.settings?.agentCmdOverrides,
        ...(args.commandOverride?.trim() ? { antigravity: args.commandOverride } : {})
      }
    }
  })
  const plan = buildAgentStartupPlan({
    ...planInputs,
    prompt: '',
    allowEmptyPromptLaunch: true
  })
  if (!plan) {
    return null
  }
  const resolvedShell = resolveStartupShell(args.platform, planInputs.shell)
  if (isCmdShellWrapperCommand(plan.launchCommand, resolvedShell)) {
    return null
  }
  const resumeCommand = buildAntigravityReferenceInvocation({
    baseCommand: plan.launchCommand,
    referencePath,
    platform: args.platform,
    shell: resolvedShell
  })
  return {
    command: buildAiVaultResumeShellCommand({
      resumeCommand,
      cwd: args.cwd,
      platform: args.platform,
      shell: resolvedShell
    }),
    ...(plan.env ? { env: plan.env } : {}),
    launchConfig: plan.launchConfig
  }
}

export function buildAntigravityReferenceInvocation(args: {
  baseCommand: string
  referencePath: string
  platform: NodeJS.Platform
  shell?: AgentStartupShell
}): string {
  const logDir = quoteAntigravityReferenceArg(
    referenceTranscriptDirectory(args.referencePath, args.platform),
    args.platform,
    args.shell,
    args.baseCommand
  )
  const prompt = quoteAntigravityReferenceArg(
    antigravityTranscriptReferencePrompt(args.referencePath),
    args.platform,
    args.shell,
    args.baseCommand
  )
  return `${args.baseCommand} --add-dir ${logDir} --prompt-interactive ${prompt}`
}

function referenceTranscriptDirectory(referencePath: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32' || isWindowsAbsolutePathLike(referencePath)
  const trimmed = windows ? referencePath.replace(/[\\/]+$/, '') : referencePath.replace(/\/+$/, '')
  const separator = windows
    ? Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    : trimmed.lastIndexOf('/')
  if (separator < 0) {
    return '.'
  }
  if (separator === 0) {
    return trimmed[0] ?? '/'
  }
  if (windows && separator === 2 && /^[A-Za-z]:/.test(trimmed)) {
    return trimmed.slice(0, 3)
  }
  return trimmed.slice(0, separator)
}

function quoteAntigravityReferenceArg(
  value: string,
  platform: NodeJS.Platform,
  shell: AgentStartupShell | undefined,
  baseCommand: string
): string {
  if (shell === 'cmd' || (!shell && platform === 'win32')) {
    return quoteCmdReferenceArg(value)
  }
  if (shell === 'powershell') {
    return quotePowerShellReferenceArg(value, baseCommand)
  }
  return quoteStartupArg(value, shell ?? 'posix')
}

function extractCommandProgram(baseCommand: string, shell: AgentStartupShell): string {
  const rest =
    shell === 'powershell'
      ? baseCommand.replace(/^\s*&\s*/, '').trimStart()
      : baseCommand.trimStart()
  if (shell !== 'cmd' && rest.startsWith("'")) {
    let index = 1
    let program = ''
    while (index < rest.length) {
      if (rest[index] === "'") {
        if (shell === 'powershell' && rest[index + 1] === "'") {
          program += "'"
          index += 2
          continue
        }
        return program
      }
      program += rest[index]
      index += 1
    }
    return program
  }
  if (rest.startsWith('"')) {
    let index = 1
    let program = ''
    while (index < rest.length) {
      if (shell === 'powershell' && rest[index] === '`' && index + 1 < rest.length) {
        program += rest[index + 1]
        index += 2
        continue
      }
      if (shell === 'posix' && rest[index] === '\\' && index + 1 < rest.length) {
        program += rest[index + 1]
        index += 2
        continue
      }
      if (rest[index] === '"') {
        if (shell !== 'posix' && rest[index + 1] === '"') {
          program += '"'
          index += 2
          continue
        }
        return program
      }
      program += rest[index]
      index += 1
    }
    return program
  }
  const raw = rest.split(/\s+/, 1)[0] ?? ''
  return shell === 'posix' ? raw : raw.replace(/^(.*?(?:^|[\\/])cmd(?:\.exe)?)\/.*$/i, '$1')
}

function isCmdShellWrapperCommand(baseCommand: string, shell: AgentStartupShell): boolean {
  const program = extractCommandProgram(baseCommand, shell)
  const basename = program.split(/[\\/]/).pop() ?? ''
  return /^cmd(?:\.exe)?$/i.test(basename)
}

function escapePowerShellWildcard(value: string): string {
  return value.replace(/[`*?[\]]/g, '`$&')
}

const PS_RESOLVE_PASSING_MODE =
  "$m = [string](Get-Variable PSNativeCommandArgumentPassing -ValueOnly -ErrorAction Ignore); if (-not $m) { $m = if ($PSVersionTable.PSVersion.Major -gt 7 -or ($PSVersionTable.PSVersion.Major -eq 7 -and $PSVersionTable.PSVersion.Minor -ge 3)) { 'Standard' } else { 'Legacy' } }"
const WINDOWS_LEGACY_NON_BATCH_BASENAME =
  /^(?:cmd|cscript|find|msiexec|sqlcmd|wscript)(?:\.exe)?$|\.(?:js|vbs|wsf)$/i
const WINDOWS_LEGACY_NON_BATCH_PATH_PATTERN =
  '(?:^|[\\\\/])(?:cmd|cscript|find|msiexec|sqlcmd|wscript)\\.exe$|\\.(?:js|vbs|wsf)$'

/** Windows PowerShell 5.1 and Legacy mode drop unescaped embedded quotes, while pwsh 7.3+ escapes them automatically. */
function quotePowerShellReferenceArg(value: string, baseCommand: string): string {
  const rawLiteral = quotePowerShellLiteral(value)
  const needsLegacyNativeEscape = value.includes('"') || (/\s/.test(value) && value.endsWith('\\'))
  const needsCmdBatchEscape = needsLegacyNativeEscape || /[&|<>^()%]/.test(value)
  if (!needsCmdBatchEscape) {
    return rawLiteral
  }
  const program = extractCommandProgram(baseCommand, 'powershell')
  const basename = program.split(/[\\/]/).pop() ?? ''
  const cmdBatchLiteral = quotePowerShellLiteral(quoteCmdReferenceArg(value))
  if (/\.(?:bat|cmd)$/i.test(basename)) {
    return `$(& { ${PS_RESOLVE_PASSING_MODE}; if ($m -eq 'Standard') { ${rawLiteral} } else { ${cmdBatchLiteral} } })`
  }
  const escapedQuotes = value.replace(/(\\*)"/g, '$1$1\\"')
  const legacyNativeLiteral = quotePowerShellLiteral(
    /\s/.test(value) ? escapedQuotes.replace(/(\\+)$/, '$1$1') : escapedQuotes
  )
  if (WINDOWS_LEGACY_NON_BATCH_BASENAME.test(basename)) {
    return needsLegacyNativeEscape
      ? `$(& { ${PS_RESOLVE_PASSING_MODE}; if ($m -eq 'Standard') { ${rawLiteral} } else { ${legacyNativeLiteral} } })`
      : rawLiteral
  }
  if (!program || /^.+\.[^.]+$/.test(basename)) {
    return needsLegacyNativeEscape
      ? `$(& { ${PS_RESOLVE_PASSING_MODE}; if ($m -in 'Standard','Windows') { ${rawLiteral} } else { ${legacyNativeLiteral} } })`
      : rawLiteral
  }
  const resolvedPath = `(Get-Command -Name ${quotePowerShellLiteral(escapePowerShellWildcard(program))} -CommandType Application -TotalCount 1 -ErrorAction Ignore | Select-Object -ExpandProperty Path)`
  if (!needsLegacyNativeEscape) {
    return `$(& { ${PS_RESOLVE_PASSING_MODE}; if ($m -ne 'Standard' -and ${resolvedPath} -match '\\.(?:bat|cmd)$') { ${cmdBatchLiteral} } else { ${rawLiteral} } })`
  }
  return `$(& { ${PS_RESOLVE_PASSING_MODE}; if ($m -eq 'Standard') { ${rawLiteral} } elseif (${resolvedPath} -match '\\.(?:bat|cmd)$') { ${cmdBatchLiteral} } elseif ($m -eq 'Windows' -and ${resolvedPath} -notmatch '${WINDOWS_LEGACY_NON_BATCH_PATH_PATTERN}') { ${rawLiteral} } else { ${legacyNativeLiteral} } })`
}

/** Encode for both cmd.exe quote/operator rules and Win32 CommandLineToArgvW (Go readNextArg). */
function quoteCmdReferenceArg(value: string): string {
  if (value === '') {
    return '""'
  }
  const evenEmbeddedQuotes = (value.split('"').length - 1) % 2 === 0
  let quoted = '"'
  let backslashes = 0
  let cmdInQuote = true
  for (const char of value) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') {
      if (evenEmbeddedQuotes) {
        quoted += `${'\\'.repeat(backslashes * 2 + 1)}"`
        cmdInQuote = !cmdInQuote
      } else {
        quoted += `${'\\'.repeat(backslashes * 2)}""`
      }
      backslashes = 0
      continue
    }
    if (char === '%') {
      quoted += cmdInQuote ? `${'\\'.repeat(backslashes * 2)}"^%"` : `${'\\'.repeat(backslashes)}^%`
      backslashes = 0
      continue
    }
    quoted += '\\'.repeat(backslashes)
    backslashes = 0
    quoted += !cmdInQuote && /[&|<>^()]/.test(char) ? `^${char}` : char
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}
