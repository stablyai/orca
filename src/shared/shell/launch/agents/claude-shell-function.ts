import {
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { CLAUDE_PINNED_CONFIG_DIR_ENV } from '../../../agent-accounts/claude/claude-account-pin'
import {
  CLAUDE_AUTH_ENV_VARS,
  CLAUDE_AUTH_HEADER_WORDS
} from '../../../agent-accounts/claude/claude-profile-routing'

// A startup file may export an env login again after the spawn dropped it for the pin.
const PINNED_UNSET_NAMES = [...CLAUDE_AUTH_ENV_VARS, 'ORCA_CLAUDE_INJECTED_CONFIG_DIR']
const PINNED_ENV_UNSETS = PINNED_UNSET_NAMES.map((name) => `-u ${name}`).join(' ')
const POWERSHELL_AUTH_NAMES = CLAUDE_AUTH_ENV_VARS.map((name) => `'${name}'`).join(', ')
const AUTH_HEADER_PATTERN = CLAUDE_AUTH_HEADER_WORDS.join('|')
const PINNED_AWK_UNSETS = `__orca_ro=; for __orca_n in $(command awk 'BEGIN { for (k in ENVIRON) { u = toupper(k); if (u ~ /^(${PINNED_UNSET_NAMES.join('|')})$/ || (u == "ANTHROPIC_CUSTOM_HEADERS" && tolower(ENVIRON[k]) ~ /${AUTH_HEADER_PATTERN}/)) print k } }' 2>/dev/null); do command unset "$__orca_n" 2>/dev/null || __orca_ro="$__orca_ro -u $__orca_n"; done`

/**
 * Re-read account selection on every launch in Orca-routed panes with a real claude binary.
 * Missing/empty pointer restores the user's config; another pane override wins. A terminal moved
 * to one account keeps it even when a startup file exports its own CLAUDE_CONFIG_DIR.
 * Create account homes without a login silently and unset CLAUDE_CODE_OAUTH_TOKEN on managed
 * profiles (via `env -u`, which clears readonly exports too) while preserving non-OAuth Anthropic
 * auth; a pinned terminal drops every env login and credential header, as its move chose that
 * folder's own. Refuse nonabsolute pointers rather than run under the wrong account.
 *
 * Shell invariants kept out of the emitted script to preserve worker bundle budget:
 * - `typeset -f`: a user's own claude function wins; `command -v` prints bare names (`-x` checks cwd).
 * - Hook plugin: only attach when the config folder (by default `.claude` in the home Claude reads) has no Orca hooks yet; Windows paths split on `;`.
 * - WSL pointers start with `~/`, resolved against guest `$HOME`.
 * - `exec` + `unset -f`: keeps Claude leading the foreground group in bash (where `exec` only runs external binaries, not `command`) and avoids zsh function recursion or hijacking (`claude` or a user `env` such as grc).
 * - MSYS/Cygwin: exec Claude directly since exec of MSYS `env` orphans it from the pane tree; `command` (zsh: `posix_builtins`) turns a readonly error into the `env` fallback.
 * - Pinned: `awk` also names env logins in any case, as Windows reads them, and a credential ANTHROPIC_CUSTOM_HEADERS; a readonly one goes to `env -u` (`$(printf ...)` splits in zsh too).
 * - `mkdir -p -m 700`: matches Orca's private credentials folder mode.
 */
export function getPosixClaudeShellFunction(): string {
  return `__orca_claude_binary="$(unalias claude 2>/dev/null || :; command -v claude 2>/dev/null || :)"
if ! typeset -f claude >/dev/null 2>&1 && [[ -n "\${__orca_claude_binary:-}" && -x "\${__orca_claude_binary}" ]] &&
   [[ -n "\${ORCA_CLAUDE_PROFILE_POINTER:-}" || -n "\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" || "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' ]]; then
  function __orca_claude_hook_plugin {
    local __orca_plugin="\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" __orca_sep=':' __orca_config="\${HOME:-}"
    __orca_claude_plugins=
    case "$__orca_plugin" in [A-Za-z]:*) __orca_sep=';' __orca_config="\${USERPROFILE:-$__orca_config}" ;; esac
    __orca_config="\${1:-$__orca_config/.claude}"
    [ "$__orca_config" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] && [ -n "$__orca_plugin" ] || return 0
    case "$__orca_sep\${CLAUDE_CODE_PLUGIN_DIRS:-}$__orca_sep" in *"$__orca_sep$__orca_plugin$__orca_sep"*) return 0 ;; esac
    [ -f "$__orca_plugin/hooks/hooks.json" ] || return 0
    ! grep -qsE '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' "$__orca_config/settings.json" || return 0
    __orca_claude_plugins="\${CLAUDE_CODE_PLUGIN_DIRS:+$CLAUDE_CODE_PLUGIN_DIRS$__orca_sep}$__orca_plugin"
  }
  function claude {
    local __orca_claude_home __orca_claude_pointer="\${ORCA_CLAUDE_PROFILE_POINTER:-}" __orca_claude_plugins
    if [[ "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' && -z "\${CLAUDE_CODE_FORCE_TERMINAL_IMAGES+x}" ]]; then
      local -x CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1
    fi
    if [ -n "\${${CLAUDE_PINNED_CONFIG_DIR_ENV}:-}" ]; then
      __orca_claude_hook_plugin "$${CLAUDE_PINNED_CONFIG_DIR_ENV}"
      ( [ -z "$__orca_claude_plugins" ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
        [ -z "\${ZSH_VERSION:-}" ] || setopt posix_builtins
        ${PINNED_AWK_UNSETS}
        case "\${OSTYPE:-}" in msys*|cygwin*)
          [ -z "$__orca_ro" ] && command unset ${PINNED_UNSET_NAMES.join(' ')} 2>/dev/null &&
            command export CLAUDE_CONFIG_DIR="$${CLAUDE_PINNED_CONFIG_DIR_ENV}" 2>/dev/null &&
            { unset -f claude; exec claude "$@"; } ;; esac
        unset -f env 2>/dev/null || :; exec env ${PINNED_ENV_UNSETS} $(printf %s "$__orca_ro") CLAUDE_CONFIG_DIR="$${CLAUDE_PINNED_CONFIG_DIR_ENV}" claude "$@" ); return
    fi
    if [ -z "$__orca_claude_pointer" ]; then
      __orca_claude_hook_plugin "\${CLAUDE_CONFIG_DIR:-}"
      if [ -n "$__orca_claude_plugins" ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      command claude "$@"; return
    fi
    case "$__orca_claude_pointer" in '~/'*) __orca_claude_pointer="\${HOME:-}/\${__orca_claude_pointer#??}" ;; esac
    __orca_claude_home="$(cat "$__orca_claude_pointer" 2>/dev/null || :)"
    if [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ "$CLAUDE_CONFIG_DIR" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] &&
      { [ -z "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ] || [ "\${CLAUDE_CONFIG_DIR%/}" != "\${ORCA_CLAUDE_USER_CONFIG_DIR%/}" ]; }; then
      __orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR"
      if [ -n "$__orca_claude_plugins" ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      command claude "$@"; return
    fi
    if [ -z "$__orca_claude_home" ] && [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -n "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ]; then
      __orca_claude_hook_plugin "$ORCA_CLAUDE_USER_CONFIG_DIR"
      ( unset ORCA_CLAUDE_INJECTED_CONFIG_DIR; export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR"
        [ -z "$__orca_claude_plugins" ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; unset -f claude; exec claude "$@" ); return
    fi
    if [ -z "$__orca_claude_home" ]; then
      __orca_claude_hook_plugin ''
      ( unset CLAUDE_CONFIG_DIR ORCA_CLAUDE_INJECTED_CONFIG_DIR
        [ -z "$__orca_claude_plugins" ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; unset -f claude; exec claude "$@" ); return
    fi
    case "$__orca_claude_home" in /*|[A-Za-z]:*) ;; *) return 1 ;; esac
    [ -d "$__orca_claude_home" ] || mkdir -p -m 700 -- "$__orca_claude_home" 2>/dev/null
    ( case "\${OSTYPE:-}" in msys*|cygwin*) [ -z "\${ZSH_VERSION:-}" ] || setopt posix_builtins
        command unset CLAUDE_CODE_OAUTH_TOKEN 2>/dev/null &&
          command export CLAUDE_CONFIG_DIR="$__orca_claude_home" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$__orca_claude_home" 2>/dev/null &&
          { unset -f claude; exec claude "$@"; } ;; esac
      unset -f env 2>/dev/null || :; exec env -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR="$__orca_claude_home" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$__orca_claude_home" claude "$@" )
  }
fi
unset __orca_claude_binary
`
}

/**
 * Leading newline separates the preceding codex fragment, which has no trailing newline.
 * Uses `command env` because a user `env` function (e.g. grc's) pipes stdout and puts Claude in --print mode.
 */
export function getFishClaudeShellFunction(): string {
  return `
set -l __orca_claude_type (type -t claude 2>/dev/null)
if test "$__orca_claude_type" = file; and begin; test -n "$ORCA_CLAUDE_PROFILE_POINTER"; or test -n "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"; or test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; end
  function __orca_claude_hook_plugin
    set -l plugin "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"
    set -l sep ':'
    set -l config "$HOME/.claude"
    if string match -qr '^[A-Za-z]:' -- "$plugin"
      set sep ';'
      test -n "$USERPROFILE"; and set config "$USERPROFILE/.claude"
    end
    test -n "$argv[1]"; and set config "$argv[1]"
    test "$config" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and test -n "$plugin"; or return 0
    contains -- "$plugin" (string split -- $sep "$CLAUDE_CODE_PLUGIN_DIRS"); and return 0
    test -f "$plugin/hooks/hooks.json"; or return 0
    test -f "$config/settings.json"; and string match -qr -- '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' < "$config/settings.json"; and return 0
    if test -n "$CLAUDE_CODE_PLUGIN_DIRS"; echo "$CLAUDE_CODE_PLUGIN_DIRS$sep$plugin"; else; echo "$plugin"; end
  end
  function claude
    test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; and not set -q CLAUDE_CODE_FORCE_TERMINAL_IMAGES; and set -lx CLAUDE_CODE_FORCE_TERMINAL_IMAGES 1
    if test -n "$${CLAUDE_PINNED_CONFIG_DIR_ENV}"
      set -l plugins (__orca_claude_hook_plugin "$${CLAUDE_PINNED_CONFIG_DIR_ENV}")
      test -n "$plugins"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      set -l unsets
      string match -qir '${AUTH_HEADER_PATTERN}' -- "$ANTHROPIC_CUSTOM_HEADERS"; and set unsets -u ANTHROPIC_CUSTOM_HEADERS
      command env ${PINNED_ENV_UNSETS} $unsets CLAUDE_CONFIG_DIR="$${CLAUDE_PINNED_CONFIG_DIR_ENV}" claude $argv
      return $status
    end
    if test -z "$ORCA_CLAUDE_PROFILE_POINTER"
      set -l plugins (__orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR")
      test -n "$plugins"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command claude $argv
      return $status
    end
    set -l pointer (string replace -r '^~/' "$HOME/" -- "$ORCA_CLAUDE_PROFILE_POINTER")
    set -l profile (cat "$pointer" 2>/dev/null)
    set -l own (string trim -r -c / -- "$ORCA_CLAUDE_USER_CONFIG_DIR")
    set -l current (string trim -r -c / -- "$CLAUDE_CONFIG_DIR")
    if test -n "$CLAUDE_CONFIG_DIR"; and test "$CLAUDE_CONFIG_DIR" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and begin; test -z "$own"; or test "$current" != "$own"; end
      set -l plugins (__orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR")
      test -n "$plugins"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command claude $argv
      return $status
    end
    if test -z "$profile"; and test -n "$CLAUDE_CONFIG_DIR"; and test -n "$ORCA_CLAUDE_USER_CONFIG_DIR"
      set -l plugins (__orca_claude_hook_plugin "$ORCA_CLAUDE_USER_CONFIG_DIR")
      test -n "$plugins"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command env -u ORCA_CLAUDE_INJECTED_CONFIG_DIR CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" claude $argv
      return $status
    end
    if test -z "$profile"
      set -l plugins (__orca_claude_hook_plugin '')
      test -n "$plugins"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR claude $argv
      return $status
    end
    if not string match -qr '^(/|[A-Za-z]:)' -- "$profile"
      return 1
    end
    test -d "$profile"; or mkdir -p -m 700 -- "$profile" 2>/dev/null
    command env -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR="$profile" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$profile" claude $argv
  end
end
set -e __orca_claude_type
`
}

/**
 * PowerShell wrapper: normalizes Windows path separators when comparing user config dir,
 * preserves pane-local overrides, attaches Orca's hook plugin when absent, and restores env via
 * `Remove-Item` (on .NET 9+, setting `$null` writes `""` instead of deleting the env var).
 * Skips npm's `claude.ps1` (blocked by Restricted/AllSigned execution policy) and `claude.cmd`
 * on multi-line prompts (which cmd.exe cuts at the first newline) for the target they wrap.
 */
export function getPowerShellClaudeShellFunction(): string {
  return `if (($env:ORCA_CLAUDE_PROFILE_POINTER -or $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} -or $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}') -and
    (Get-Command claude -ea 0 | Select-Object -First 1 | Where-Object CommandType -in Application, ExternalScript)) {
function Global:claude {
    $ns = @('CLAUDE_CONFIG_DIR', 'ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES', 'CLAUDE_CODE_PLUGIN_DIRS', 'ANTHROPIC_CUSTOM_HEADERS', ${POWERSHELL_AUTH_NAMES})
    $sv = @{}
    foreach ($n in $ns) { $sv[$n] = [Environment]::GetEnvironmentVariable($n) }
    try {
        if ($env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and !(Test-Path Env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES)) {
            $env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES = '1'
        }
        $pt = $env:ORCA_CLAUDE_PROFILE_POINTER
        $ac = ''
        if ([IO.File]::Exists($pt)) {
            $ac = [IO.File]::ReadAllText($pt).TrimEnd()
        }
        $u = $env:ORCA_CLAUDE_USER_CONFIG_DIR
        $ow = ("$u" -replace '/', '\\').TrimEnd('\\')
        if ($env:${CLAUDE_PINNED_CONFIG_DIR_ENV}) {
            foreach ($name in @('ORCA_CLAUDE_INJECTED_CONFIG_DIR', ${POWERSHELL_AUTH_NAMES})) { Remove-Item "Env:$name" -ea 0 }
            if ($env:ANTHROPIC_CUSTOM_HEADERS -match '${AUTH_HEADER_PATTERN}') { Remove-Item Env:ANTHROPIC_CUSTOM_HEADERS }
            $env:CLAUDE_CONFIG_DIR = $env:${CLAUDE_PINNED_CONFIG_DIR_ENV}
        } elseif (!$pt -or (
            $env:CLAUDE_CONFIG_DIR -and $env:CLAUDE_CONFIG_DIR -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and
            (!$ow -or ("$env:CLAUDE_CONFIG_DIR" -replace '/', '\\').TrimEnd('\\') -ne $ow))) {
        } elseif (!$ac) {
            Remove-Item Env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -ea 0
            if ($env:CLAUDE_CONFIG_DIR -and $u) { $env:CLAUDE_CONFIG_DIR = $u }
            else { Remove-Item Env:CLAUDE_CONFIG_DIR -ea 0 }
        } elseif (![IO.Path]::IsPathRooted($ac)) {
            $global:__ox = $global:LASTEXITCODE = 1
            return
        } else {
            if (![IO.Directory]::Exists($ac)) { $null = New-Item -ItemType Directory -Path $ac -Force -ea 0 }
            Remove-Item Env:CLAUDE_CODE_OAUTH_TOKEN -ea 0
            $env:CLAUDE_CONFIG_DIR = $ac
            $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR = $ac
        }
        $pl = $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}
        $cf = ($env:CLAUDE_CONFIG_DIR, "$(($env:USERPROFILE, $HOME -match '.')[0])/.claude" -match '.')[0]
        $sp = [IO.Path]::PathSeparator
        $ps = @("$env:CLAUDE_CODE_PLUGIN_DIRS".Split($sp) -match '.')
        if ($pl -and $cf -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $ps -notcontains $pl -and
            [IO.File]::Exists("$pl/hooks/hooks.json") -and
            !(Select-String -Quiet '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' -LiteralPath "$cf/settings.json" -ea 0)) {
            $env:CLAUDE_CODE_PLUGIN_DIRS = ($ps + $pl) -join $sp
        }
        $e = (Get-Command claude -Type Application,ExternalScript -ea Stop | Select-Object -First 1).Source
        $f = @()
        $p1 = $e -like '*.ps1'
        if ($p1 -or ($e -match '\\.(bat|cmd)$' -and $args -match '[\\r\\n]')) {
            $d = [IO.Path]::GetDirectoryName($e)
            $k = "$d/node_modules/@anthropic-ai/claude-code"
            if ([IO.File]::Exists("$k/bin/claude.exe")) { $e = "$k/bin/claude.exe" }
            elseif ([IO.File]::Exists("$k/cli.js")) {
                $e = if ([IO.File]::Exists("$d/node.exe")) { "$d/node.exe" } else { 'node.exe' }
                $f = @("$k/cli.js")
            } elseif (!$p1) {
                $e = "$d/claude.ps1"
                if (![IO.File]::Exists($e)) { throw "The claude batch file in $d cuts multi-line prompts" }
            }
        }
        $v = @(__OrcaEscapeNativeArgs $e $args)
        $global:LASTEXITCODE = 1
        if ($MyInvocation.ExpectingInput) { $input | & $e @f @v } else { & $e @f @v }
        $global:__ox = $global:LASTEXITCODE = $LASTEXITCODE
    } catch { $global:__ox = $global:LASTEXITCODE = 1; Write-Error $_ -ea Continue }
    finally {
        foreach ($n in $ns) {
            if ($null -eq $sv[$n]) { Remove-Item -LiteralPath "Env:$n" -ea 0 }
            else { [Environment]::SetEnvironmentVariable($n, $sv[$n]) }
        }
    }
}
}
`
}
