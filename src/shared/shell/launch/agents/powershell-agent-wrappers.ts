import { getPowerShellClaudeShellFunction } from './claude-shell-function'
import { getPowerShellCodexShellLaunchPreflight } from './codex-shell-function'
import { getPowerShellEscapeNativeArgsFunction } from '../powershell-native-argument'
import {
  TUI_AGENT_CONFIG,
  getTuiAgentLaunchCommand
} from '../../../agent-launch/catalog/tui-agent-config'

// Why: claude and codex have their own wrappers; other agents on argv would lose prompt quotes on Windows PowerShell 5.1.
const OWN_WRAPPER_AGENTS = new Set(['claude', 'codex'])
const ARGV_PROMPT_MODES = new Set([
  'argv',
  'flag-prompt',
  'flag-prompt-interactive',
  'flag-interactive'
])

/** Command names Orca types for agents that carry the prompt on argv, except those with their own wrapper. */
export function getPowerShellArgvAgentNames(): string[] {
  const names = Object.entries(TUI_AGENT_CONFIG)
    .filter(
      ([agent, config]) =>
        !OWN_WRAPPER_AGENTS.has(agent) && ARGV_PROMPT_MODES.has(config.promptInjectionMode)
    )
    .map(([, config]) => getTuiAgentLaunchCommand(config, 'win32').split(' ')[0])
  return [...new Set(names)]
}

/** One alias per agent name, resolved at call time: probing PATH for every name at pane start costs ~0.7s on Windows. */
function getPowerShellArgvAgentWrapper(): string {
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
if ($env:OS -eq 'Windows_NT') {
    foreach ($n in '${getPowerShellArgvAgentNames().join(' ')}' -split ' ') {
        if (-not (Test-Path "Alias:$n") -and -not (Test-Path "Function:$n")) { Set-Alias $n __OrcaAgent -Scope Global }
    }
}`
}

/** Orca's PowerShell agent wrappers, after the argument escaping they call. */
export function getPowerShellAgentWrappers(): string {
  return [
    getPowerShellEscapeNativeArgsFunction(),
    getPowerShellCodexShellLaunchPreflight(),
    getPowerShellClaudeShellFunction(),
    getPowerShellArgvAgentWrapper()
  ].join('\n')
}
