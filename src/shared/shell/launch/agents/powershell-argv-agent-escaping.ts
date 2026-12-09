import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import {
  TUI_AGENT_CONFIG,
  getTuiAgentLaunchCommand,
  isTuiAgent
} from '../../../agent-launch/catalog/tui-agent-config'

// Why: claude and codex have their own wrappers; other argv agents lose prompt quotes on Windows PowerShell 5.1 (#61481).
const OWN_WRAPPER_AGENTS = new Set<TuiAgent>(['claude', 'codex'])
const ARGV_PROMPT_MODES = new Set([
  'argv',
  'flag-prompt',
  'flag-prompt-interactive',
  'flag-interactive'
])

/** Agents whose Orca-built launch line carries the prompt on argv and has no PowerShell wrapper of its own. */
export function isPowerShellEscapedArgvAgent(agent: TuiAgent): boolean {
  return (
    !OWN_WRAPPER_AGENTS.has(agent) &&
    ARGV_PROMPT_MODES.has(TUI_AGENT_CONFIG[agent].promptInjectionMode)
  )
}

/** Command names Orca types for those agents. */
export function getPowerShellArgvAgentNames(): string[] {
  const names = Object.keys(TUI_AGENT_CONFIG)
    .filter(isTuiAgent)
    .filter(isPowerShellEscapedArgvAgent)
    .map((agent) => getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[agent], 'win32').split(' ')[0])
  return [...new Set(names)]
}

/** Aliases for the wait-for-setup gate only. Its powershell.exe starts for one launch and exits with the agent, so
 * nothing a user types later can resolve to them. Panes escape on the launch line instead. */
export function getPowerShellGateAgentAliases(): string {
  return `function Global:__OrcaAgent {
    $n = $MyInvocation.InvocationName
    $e = Get-Command $n -CommandType Application,ExternalScript -TotalCount 1 -ea 0
    if (-not $e) {
        # Why: drop the alias for one call so PowerShell reports its own not-recognized error.
        Remove-Item "Alias:$n"
        try { & $n @args } finally { Set-Alias $n __OrcaAgent -Scope Global }
        return
    }
    $a = @(__OrcaEscapeNativeArgs $e.Source $args)
    if ($MyInvocation.ExpectingInput) { $input | & $e.Source @a } else { & $e.Source @a }
    $global:LASTEXITCODE = $LASTEXITCODE
}
foreach ($n in '${getPowerShellArgvAgentNames().join(' ')}' -split ' ') {
    if (-not (Test-Path "Alias:$n") -and -not (Test-Path "Function:$n")) { Set-Alias $n __OrcaAgent -Scope Global }
}`
}
