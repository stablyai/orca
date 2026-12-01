import {
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV
} from '../../../agent-hook-listener/providers/claude/view/claude-agent-view'

export function getPowerShellClaudeShellFunction(): string {
  return `$orcaClaudeCommand = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1
if (($env:ORCA_CLAUDE_PROFILE_POINTER -or $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} -or $env:${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV} -or $env:${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV} -or $env:${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV} -or $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}') -and $orcaClaudeCommand -and
    $orcaClaudeCommand.CommandType -in @("Application", "ExternalScript")) {
function Global:claude {
    $names = @('CLAUDE_CONFIG_DIR', 'ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES', 'CLAUDE_CODE_PLUGIN_DIRS', 'ORCA_CLAUDE_CONFIG_DIR')
    $saved = @{}
    foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
    try {
        if ($env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and -not (Test-Path Env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES)) {
            $env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES = '1'
        }
        $orcaClaudeHome = ''
        if ($env:ORCA_CLAUDE_PROFILE_POINTER -and (Test-Path -LiteralPath $env:ORCA_CLAUDE_PROFILE_POINTER -PathType Leaf)) {
            $orcaClaudeHome = [IO.File]::ReadAllText($env:ORCA_CLAUDE_PROFILE_POINTER).TrimEnd()
        }
        # Why the separator swap: Windows names one folder with either separator.
        $own = ("$env:ORCA_CLAUDE_USER_CONFIG_DIR" -replace '/', '\\').TrimEnd('\\')
        if (-not $env:ORCA_CLAUDE_PROFILE_POINTER -or (
            $env:CLAUDE_CONFIG_DIR -and $env:CLAUDE_CONFIG_DIR -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and
            (-not $own -or ("$env:CLAUDE_CONFIG_DIR" -replace '/', '\\').TrimEnd('\\') -ne $own))) {
            # A value set in this pane, other than the user's own, wins.
        } elseif (-not $orcaClaudeHome) {
            Remove-Item Env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -ErrorAction SilentlyContinue
            if ($env:CLAUDE_CONFIG_DIR -and $env:ORCA_CLAUDE_USER_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR = $env:ORCA_CLAUDE_USER_CONFIG_DIR }
            else { Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue }
        } elseif (-not [IO.Path]::IsPathRooted($orcaClaudeHome)) {
            $global:LASTEXITCODE = 1
            return
        } else {
            if (-not [IO.Directory]::Exists($orcaClaudeHome)) { $null = New-Item -ItemType Directory -Path $orcaClaudeHome -Force -ErrorAction SilentlyContinue }
            $env:CLAUDE_CONFIG_DIR = $orcaClaudeHome
            $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR = $orcaClaudeHome
        }
        # Why: suppress Orca plugins only for refused config folders and restore eligible ones when switching to an allowed account.
        $sep = [IO.Path]::PathSeparator
        $orcaConfig = $env:CLAUDE_CONFIG_DIR
        $defaultConfig = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { '' }
        $rawTarget = if ($orcaConfig) { $orcaConfig } else { $defaultConfig }
        $targetConfig = ($rawTarget -replace '/', '\\').TrimEnd('\\')
        if ($targetConfig) {
            try { $targetConfig = [IO.Path]::GetFullPath([IO.Path]::Combine($PWD.ProviderPath, $targetConfig)).TrimEnd('\\') } catch {}
        }
        $refusedList = @("$env:${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}".Split($sep) | Where-Object { $_ } | ForEach-Object { ($_ -replace '/', '\\').TrimEnd('\\') })
        $plugins = @("$env:CLAUDE_CODE_PLUGIN_DIRS".Split($sep) | Where-Object { $_ })
        if ($targetConfig -and $refusedList -contains $targetConfig) {
            $orcaOwned = @($env:ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR, $env:${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}, $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}, $env:${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}) | Where-Object { $_ }
            $kept = @($plugins | Where-Object { $orcaOwned -notcontains $_ })
            if ($kept.Count -ne $plugins.Count) {
                $env:CLAUDE_CODE_PLUGIN_DIRS = $kept -join $sep
            }
        } else {
            $viewPlugin = $env:${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}
            if ($viewPlugin -and (Test-Path -LiteralPath (Join-Path $viewPlugin '.claude-plugin/plugin.json') -PathType Leaf)) {
                if ($plugins -notcontains $viewPlugin) {
                    $plugins = @($plugins) + $viewPlugin
                    $env:CLAUDE_CODE_PLUGIN_DIRS = $plugins -join $sep
                }
                $env:ORCA_CLAUDE_CONFIG_DIR = if ($orcaConfig) { $orcaConfig } else { $targetConfig }
            }
            $orcaPlugin = if ($env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}) { $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} } else { $env:${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV} }
            if ($orcaPlugin -and $orcaConfig -and $orcaConfig -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $plugins -notcontains $orcaPlugin -and
                (Test-Path -LiteralPath (Join-Path $orcaPlugin 'hooks/hooks.json') -PathType Leaf) -and
                -not (Select-String -Quiet -Pattern '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' -LiteralPath (Join-Path $orcaConfig 'settings.json') -ErrorAction SilentlyContinue)) {
                $env:CLAUDE_CODE_PLUGIN_DIRS = (@($plugins) + $orcaPlugin) -join $sep
            }
        }
        $binary = Get-Command claude -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1
        $claudeArgs = @(__OrcaEscapeNativeArgs $binary.Source $args)
        if ($MyInvocation.ExpectingInput) { $input | & $binary.Source @claudeArgs } else { & $binary.Source @claudeArgs }
        $global:LASTEXITCODE = $LASTEXITCODE
    } catch { $global:LASTEXITCODE = 1; Write-Error $_ -ErrorAction Continue }
    finally {
        # Why Remove-Item: on .NET 9+ a $null value (passed as "") creates the variable empty instead of deleting it.
        foreach ($name in $names) {
            if ($null -eq $saved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
            else { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
        }
    }
}
}
Remove-Variable orcaClaudeCommand -ErrorAction SilentlyContinue
`
}
