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

// Keep emitted PowerShell compact: EncodedCommand uses UTF-16LE base64 (~2.67x) under Windows' 32,767-char argv cap.
export function getPowerShellClaudeShellFunction(): string {
  return `$c=Get-Command claude -ea 0|select -f 1
if(($env:ORCA_CLAUDE_PROFILE_POINTER -or $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} -or $env:${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV} -or $env:${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV} -or $env:${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV} -or $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}') -and $c -and $c.CommandType -in @('Application','ExternalScript')){
function Global:claude{
$n=@('CLAUDE_CONFIG_DIR','ORCA_CLAUDE_INJECTED_CONFIG_DIR','CLAUDE_CODE_FORCE_TERMINAL_IMAGES','CLAUDE_CODE_PLUGIN_DIRS','ORCA_CLAUDE_CONFIG_DIR')
$s=@{};foreach($k in $n){$s[$k]=[Environment]::GetEnvironmentVariable($k,'Process')}
try{
if($env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and -not (Test-Path Env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES)){$env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES='1'}
$h=''
if($env:ORCA_CLAUDE_PROFILE_POINTER -and (Test-Path -LiteralPath $env:ORCA_CLAUDE_PROFILE_POINTER -PathType Leaf)){$h=[IO.File]::ReadAllText($env:ORCA_CLAUDE_PROFILE_POINTER).TrimEnd()}
$o=("$env:ORCA_CLAUDE_USER_CONFIG_DIR" -replace '/','\\').TrimEnd('\\')
if(-not $env:ORCA_CLAUDE_PROFILE_POINTER -or ($env:CLAUDE_CONFIG_DIR -and $env:CLAUDE_CONFIG_DIR -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and (-not $o -or ("$env:CLAUDE_CONFIG_DIR" -replace '/','\\').TrimEnd('\\') -ne $o))){}
elseif(-not $h){ri Env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -ea 0;if($env:CLAUDE_CONFIG_DIR -and $env:ORCA_CLAUDE_USER_CONFIG_DIR){$env:CLAUDE_CONFIG_DIR=$env:ORCA_CLAUDE_USER_CONFIG_DIR}else{ri Env:CLAUDE_CONFIG_DIR -ea 0}}
elseif(-not [IO.Path]::IsPathRooted($h)){$global:LASTEXITCODE=1;return}
else{if(-not [IO.Directory]::Exists($h)){$null=New-Item -ItemType Directory -Path $h -Force -ea 0};$env:CLAUDE_CONFIG_DIR=$h;$env:ORCA_CLAUDE_INJECTED_CONFIG_DIR=$h}
$sp=[IO.Path]::PathSeparator;$oc=$env:CLAUDE_CONFIG_DIR;$eR=$env:${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV};$eV=$env:${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV};$eH=$env:${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV};$hp=if($env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}){$env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}}else{$eH}
if($eR -or $eV -or ($hp -and $oc -and $oc -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR)){
$dc=if($env:USERPROFILE){Join-Path $env:USERPROFILE '.claude'}else{''}
$rt=if($oc){$oc}else{$dc}
$tc=($rt -replace '/','\\').TrimEnd('\\')
if($tc){try{$tc=[IO.Path]::GetFullPath([IO.Path]::Combine($PWD.ProviderPath,$tc)).TrimEnd('\\')}catch{}}
$rl=@("$eR".Split($sp)|?{$_}|%{($_ -replace '/','\\').TrimEnd('\\')})
$pl=@("$env:CLAUDE_CODE_PLUGIN_DIRS".Split($sp)|?{$_})
if($tc -and $rl -contains $tc){
$oo=@($env:ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR,$eV,$env:${CLAUDE_HOOK_PLUGIN_DIR_ENV},$eH)|?{$_}
$kp=@($pl|?{$oo -notcontains $_})
if($kp.Count -ne $pl.Count){$env:CLAUDE_CODE_PLUGIN_DIRS=$kp -join $sp}
}else{
if($eV -and (Test-Path -LiteralPath (Join-Path $eV '.claude-plugin/plugin.json') -PathType Leaf)){
if($pl -notcontains $eV){$pl=@($pl)+$eV;$env:CLAUDE_CODE_PLUGIN_DIRS=$pl -join $sp}
$env:ORCA_CLAUDE_CONFIG_DIR=if($oc){$oc}else{$tc}
}
if($hp -and $oc -and $oc -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $pl -notcontains $hp -and (Test-Path -LiteralPath (Join-Path $hp 'hooks/hooks.json') -PathType Leaf) -and -not (Select-String -Quiet -Pattern '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' -LiteralPath (Join-Path $oc 'settings.json') -ea 0)){
$env:CLAUDE_CODE_PLUGIN_DIRS=(@($pl)+$hp) -join $sp
}}}
$b=Get-Command claude -CommandType Application,ExternalScript -ea Stop|select -f 1
$a=@(__OrcaEscapeNativeArgs $b.Source $args)
if($MyInvocation.ExpectingInput){$input|& $b.Source @a}else{& $b.Source @a}
$global:LASTEXITCODE=$LASTEXITCODE
}catch{$global:LASTEXITCODE=1;Write-Error $_ -ea Continue}
finally{foreach($k in $n){if($null -eq $s[$k]){ri -LiteralPath "Env:$k" -ea 0}else{[Environment]::SetEnvironmentVariable($k,$s[$k],'Process')}}}
}}
rv c -ea 0
`
}
