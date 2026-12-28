import {
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_KEEP_PERMISSION_HOOK_ENV,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN,
  CLAUDE_PERMISSION_GUARD_SKIP_ENV,
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_PERMISSION_LAUNCH_SCRIPT,
  CLAUDE_VALUE_OPTIONS_FILE
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { CLAUDE_SKIP_OFF_PATTERN } from '../../../agent-launch/permissions/claude-skip-off-settings'

// Settings are matched as text, line by line: a shell has no JSON parser.
const SPACE = { posix: '[:space:]', perl: '\\s' }

function bypassDefaultPattern(space: string): string {
  return `"defaultMode"[${space}]*:[${space}]*"bypassPermissions"`
}

/** Claude reads a project's settings from the folder it starts in, never from one above it. In a git repository
 *  the local file also comes from the main checkout, though not on Windows. */
const LOCAL_SETTINGS = '.claude/settings.local.json'
const PROJECT_SETTINGS = `.claude/settings.json ${LOCAL_SETTINGS}`

/**
 * Re-read account selection on every launch in Orca-routed panes with a real claude binary.
 * Missing/empty pointer restores the user's config; another pane override wins.
 * Create account homes without a login silently and unset CLAUDE_CODE_OAUTH_TOKEN on managed
 * profiles (via `env -u`, which clears readonly exports too) while preserving non-OAuth Anthropic
 * auth. Refuse nonabsolute pointers rather than run under the wrong account.
 *
 * Shell invariants kept out of the emitted script to preserve worker bundle budget:
 * - `typeset -f`: a user's own claude function wins; `command -v` prints bare names (`-x` checks cwd).
 * - Hook plugin: only attach when the config folder (by default `.claude` in the home Claude reads) has no Orca hooks yet; Windows paths split on `;`.
 * - Permission plugin: Claude ignores its guard-skip variable outside bypass mode and while its settings turn it off, so only a bypass launch with it on and no such settings goes without. The status plugin may already hold the hook, and the hook itself leaves an approval to settings that hold it.
 * - Settings that turn it off: lists span lines, so they are matched without whitespace. The pipe's output is read, not its status, which `pipefail` changes. `--git-common-dir` ends in `.git` except in a submodule.
 * - WSL pointers start with `~/`, resolved against guest `$HOME`.
 * - `exec` + `unset -f`: keeps Claude leading the foreground group in bash (where `exec` only runs external binaries, not `command`) and avoids zsh function recursion or hijacking (`claude` or a user `env` such as grc).
 * - MSYS/Cygwin: exec Claude directly since exec of MSYS `env` orphans it from the pane tree; `command` (zsh: `posix_builtins`) turns a readonly error into the `env` fallback.
 * - `mkdir -p -m 700`: matches Orca's private credentials folder mode.
 */
export function getPosixClaudeShellFunction(): string {
  return `__orca_claude_binary="$(unalias claude 2>/dev/null || :; command -v claude 2>/dev/null || :)"
if ! typeset -f claude >/dev/null 2>&1 && [[ -n "\${__orca_claude_binary:-}" && -x "\${__orca_claude_binary}" ]] &&
   [[ -n "\${ORCA_CLAUDE_PROFILE_POINTER:-}" || -n "\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" || "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' ]]; then
  function __orca_claude_hook_plugin {
    local __orca_plugin="\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" __orca_permission="\${${CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV}:-}"
    local __orca_skip="\${${CLAUDE_PERMISSION_GUARD_SKIP_ENV}:-}" __orca_sep=':' __orca_config="\${HOME:-}" __orca_list __orca_mode= __orca_valued __orca_root= __orca_nl=$'\\n'
    __orca_claude_plugins="\${CLAUDE_CODE_PLUGIN_DIRS:-}"
    case "$__orca_plugin" in [A-Za-z]:*) __orca_sep=';' __orca_config="\${USERPROFILE:-$__orca_config}" ;; esac
    __orca_config="\${1:-$__orca_config/.claude}"
    __orca_list="$__orca_sep$__orca_claude_plugins$__orca_sep"
    if [ -z "\${2:-}" ] && [ "$__orca_config" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] && [ -n "$__orca_plugin" ] &&
      [ "\${__orca_list#*"$__orca_sep$__orca_plugin$__orca_sep"}" = "$__orca_list" ] && [ -f "$__orca_plugin/hooks/hooks.json" ] &&
      ! grep -qsE '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' "$__orca_config/settings.json"; then
      __orca_claude_plugins="\${__orca_claude_plugins:+$__orca_claude_plugins$__orca_sep}$__orca_plugin"
      __orca_list="$__orca_sep$__orca_claude_plugins$__orca_sep"
    fi
    [ -n "$__orca_permission" ] || return 0
    shift 2
    case "\${__orca_skip//[[:space:]]/}" in 1|[Tt][Rr][Uu][Ee]|[Yy][Ee][Ss]|[Oo][Nn]) __orca_skip=1 ;; *) __orca_skip= ;; esac
    if [ -n "$__orca_skip" ]; then
      __orca_valued="$__orca_nl$(cat "$__orca_permission/${CLAUDE_VALUE_OPTIONS_FILE}" 2>/dev/null)$__orca_nl"
      while [ $# -gt 0 ] && [ "$1" != -- ]; do
        case "$1" in
          --dangerously-skip-permissions) __orca_mode=bypassPermissions; break ;;
          --permission-mode) __orca_mode="\${2:-}" ;;
          --permission-mode=*) __orca_mode="\${1#*=}" ;;
        esac
        case "$__orca_valued" in *"$__orca_nl$1$__orca_nl"*) [ $# -lt 2 ] || shift ;; esac
        shift
      done
      case "$__orca_mode" in
        bypassPermissions) ;;
        '') grep -qsE '${bypassDefaultPattern(SPACE.posix)}' "$__orca_config/settings.json" || __orca_skip= ;;
        *) __orca_skip= ;;
      esac
    fi
    if [ -n "$__orca_skip" ]; then
      if [ "$__orca_sep" = : ]; then
        __orca_root="$(command git rev-parse --git-common-dir 2>/dev/null || :)"
        case "$__orca_root" in
          .git|*/.git) __orca_root="\${__orca_root%.git}." ;;
          *) __orca_root="$(command git rev-parse --show-toplevel 2>/dev/null || :)" ;;
        esac
        [ ! "$__orca_root" -ef "\${HOME:-}" ] || __orca_root=
      fi
      [ -z "$(command cat "$__orca_config/settings.json" ${PROJECT_SETTINGS} \${__orca_root:+"$__orca_root/${LOCAL_SETTINGS}"} 2>/dev/null |
        LC_ALL=C tr -d '[:space:]' | LC_ALL=C grep -oE '${CLAUDE_SKIP_OFF_PATTERN}')" ] || __orca_skip=
    fi
    case "$__orca_list" in *"$__orca_sep$__orca_plugin$__orca_sep"*)
      ! grep -qs '"PermissionRequest"' "$__orca_plugin/hooks/hooks.json" || __orca_skip=1 ;;
    esac
    case "$__orca_list" in *"$__orca_sep$__orca_permission$__orca_sep"*)
      [ -n "$__orca_skip" ] || return 0
      __orca_list="\${__orca_list%%"$__orca_sep$__orca_permission$__orca_sep"*}$__orca_sep\${__orca_list#*"$__orca_sep$__orca_permission$__orca_sep"}"
      __orca_list="\${__orca_list#"$__orca_sep"}"
      __orca_claude_plugins="\${__orca_list%"$__orca_sep"}"
      return 0 ;;
    esac
    [ -z "$__orca_skip" ] && [ -f "$__orca_permission/hooks/hooks.json" ] || return 0
    __orca_claude_plugins="\${__orca_claude_plugins:+$__orca_claude_plugins$__orca_sep}$__orca_permission"
  }
  function claude {
    local __orca_claude_home __orca_claude_pointer="\${ORCA_CLAUDE_PROFILE_POINTER:-}" __orca_claude_plugins
    if [[ "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' && -z "\${CLAUDE_CODE_FORCE_TERMINAL_IMAGES+x}" ]]; then
      local -x CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1
    fi
    if [ -n "\${${CLAUDE_KEEP_PERMISSION_HOOK_ENV}:-}" ] && [ -n "\${${CLAUDE_PERMISSION_GUARD_SKIP_ENV}:-}" ]; then
      local -x ${CLAUDE_PERMISSION_GUARD_SKIP_ENV}=
    fi
    if [ -z "$__orca_claude_pointer" ]; then
      __orca_claude_hook_plugin "\${CLAUDE_CONFIG_DIR:-}" '' "$@"
      [ "$__orca_claude_plugins" = "\${CLAUDE_CODE_PLUGIN_DIRS:-}" ] || local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
      command claude "$@"; return
    fi
    case "$__orca_claude_pointer" in '~/'*) __orca_claude_pointer="\${HOME:-}/\${__orca_claude_pointer#??}" ;; esac
    __orca_claude_home="$(cat "$__orca_claude_pointer" 2>/dev/null || :)"
    if [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ "$CLAUDE_CONFIG_DIR" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] &&
      { [ -z "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ] || [ "\${CLAUDE_CONFIG_DIR%/}" != "\${ORCA_CLAUDE_USER_CONFIG_DIR%/}" ]; }; then
      __orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR" '' "$@"
      [ "$__orca_claude_plugins" = "\${CLAUDE_CODE_PLUGIN_DIRS:-}" ] || local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
      command claude "$@"; return
    fi
    if [ -z "$__orca_claude_home" ] && [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -n "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ]; then
      __orca_claude_hook_plugin "$ORCA_CLAUDE_USER_CONFIG_DIR" '' "$@"
      ( unset ORCA_CLAUDE_INJECTED_CONFIG_DIR; export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR"
        [ "$__orca_claude_plugins" = "\${CLAUDE_CODE_PLUGIN_DIRS:-}" ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; unset -f claude; exec claude "$@" ); return
    fi
    if [ -z "$__orca_claude_home" ]; then
      __orca_claude_hook_plugin '' '' "$@"
      ( unset CLAUDE_CONFIG_DIR ORCA_CLAUDE_INJECTED_CONFIG_DIR
        [ "$__orca_claude_plugins" = "\${CLAUDE_CODE_PLUGIN_DIRS:-}" ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; unset -f claude; exec claude "$@" ); return
    fi
    case "$__orca_claude_home" in /*|[A-Za-z]:*) ;; *) return 1 ;; esac
    [ -d "$__orca_claude_home" ] || mkdir -p -m 700 -- "$__orca_claude_home" 2>/dev/null
    __orca_claude_hook_plugin "$__orca_claude_home" managed "$@"
    [ "$__orca_claude_plugins" = "\${CLAUDE_CODE_PLUGIN_DIRS:-}" ] || local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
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
    set -l managed "$argv[2]"
    set -e argv[1..2]
    set -l permission "$${CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV}"
    set -l settings "$config/settings.json"
    set -l dirs (string match -r '.+' -- (string split -- $sep "$CLAUDE_CODE_PLUGIN_DIRS"))
    if test -z "$managed"; and test "$config" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and test -n "$plugin"; and not contains -- "$plugin" $dirs; and test -f "$plugin/hooks/hooks.json"
      test -f "$settings"; and string match -qr -- '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' < "$settings"; or set dirs $dirs "$plugin"
    end
    set -l skip
    if string match -qir -- '^\\s*(1|true|yes|on)\\s*$' "$${CLAUDE_PERMISSION_GUARD_SKIP_ENV}"
      set -l mode
      set -l option
      set -l valued (cat "$permission/${CLAUDE_VALUE_OPTIONS_FILE}" 2>/dev/null)
      for arg in $argv
        if test -n "$option"
          test "$option" = --permission-mode; and set mode "$arg"
          set option
        else if test "$arg" = --
          break
        else if test "$arg" = --dangerously-skip-permissions
          set mode bypassPermissions
          break
        else if contains -- "$arg" $valued
          set option "$arg"
        else if string match -q -- '--permission-mode=*' "$arg"
          set mode (string replace -- '--permission-mode=' '' "$arg")
        end
      end
      if test "$mode" = bypassPermissions
        set skip 1
      else if test -z "$mode"; and test -f "$settings"
        string match -qr -- '${bypassDefaultPattern(SPACE.perl)}' < "$settings"; and set skip 1
      end
    end
    if test -n "$skip"
      set -lx LC_ALL C
      set -l files "$settings" ${PROJECT_SETTINGS}
      if test "$sep" = ':'
        set -l root (command git rev-parse --git-common-dir 2>/dev/null)
        if string match -qr '(^|/)\\.git$' -- "$root"
          set root (string replace -r '\\.git$' . -- "$root")
        else
          set root (command git rev-parse --show-toplevel 2>/dev/null)
        end
        set root (realpath "$root" 2>/dev/null)
        set -l home (realpath "$HOME" 2>/dev/null)
        test -n "$root"; and test "$root" != "$home"; and set files $files "$root/${LOCAL_SETTINGS}"
      end
      command cat $files 2>/dev/null | command tr -d '[:space:]' | command grep -qE '${CLAUDE_SKIP_OFF_PATTERN.replaceAll('\\', '\\\\')}'; and set skip
    end
    contains -- "$plugin" $dirs; and string match -q -- '*"PermissionRequest"*' < "$plugin/hooks/hooks.json"; and set skip 1
    if set -l at (contains -i -- "$permission" $dirs)
      test -n "$skip"; and set -e dirs[$at]
    else if test -z "$skip"; and test -n "$permission"; and test -f "$permission/hooks/hooks.json"
      set dirs $dirs "$permission"
    end
    string join -- $sep $dirs
  end
  function claude
    test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; and not set -q CLAUDE_CODE_FORCE_TERMINAL_IMAGES; and set -lx CLAUDE_CODE_FORCE_TERMINAL_IMAGES 1
    test -n "$${CLAUDE_KEEP_PERMISSION_HOOK_ENV}"; and set -lx ${CLAUDE_PERMISSION_GUARD_SKIP_ENV} ''
    if test -z "$ORCA_CLAUDE_PROFILE_POINTER"
      set -l plugins (__orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR" '' $argv)
      test "$plugins" != "$CLAUDE_CODE_PLUGIN_DIRS"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command claude $argv
      return $status
    end
    set -l pointer (string replace -r '^~/' "$HOME/" -- "$ORCA_CLAUDE_PROFILE_POINTER")
    set -l profile (cat "$pointer" 2>/dev/null)
    set -l own (string trim -r -c / -- "$ORCA_CLAUDE_USER_CONFIG_DIR")
    set -l current (string trim -r -c / -- "$CLAUDE_CONFIG_DIR")
    if test -n "$CLAUDE_CONFIG_DIR"; and test "$CLAUDE_CONFIG_DIR" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and begin; test -z "$own"; or test "$current" != "$own"; end
      set -l plugins (__orca_claude_hook_plugin "$CLAUDE_CONFIG_DIR" '' $argv)
      test "$plugins" != "$CLAUDE_CODE_PLUGIN_DIRS"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command claude $argv
      return $status
    end
    if test -z "$profile"; and test -n "$CLAUDE_CONFIG_DIR"; and test -n "$ORCA_CLAUDE_USER_CONFIG_DIR"
      set -l plugins (__orca_claude_hook_plugin "$ORCA_CLAUDE_USER_CONFIG_DIR" '' $argv)
      test "$plugins" != "$CLAUDE_CODE_PLUGIN_DIRS"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command env -u ORCA_CLAUDE_INJECTED_CONFIG_DIR CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" claude $argv
      return $status
    end
    if test -z "$profile"
      set -l plugins (__orca_claude_hook_plugin '' '' $argv)
      test "$plugins" != "$CLAUDE_CODE_PLUGIN_DIRS"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
      command env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR claude $argv
      return $status
    end
    if not string match -qr '^(/|[A-Za-z]:)' -- "$profile"
      return 1
    end
    test -d "$profile"; or mkdir -p -m 700 -- "$profile" 2>/dev/null
    set -l plugins (__orca_claude_hook_plugin "$profile" managed $argv)
    test "$plugins" != "$CLAUDE_CODE_PLUGIN_DIRS"; and set -lx CLAUDE_CODE_PLUGIN_DIRS "$plugins"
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
 * A batch file ends its arguments at the first newline, so a multi-line prompt skips npm's `claude.cmd`
 * for the program it wraps.
 * Keep it short: a pane's whole startup script, encoded, has to fit one Windows command line.
 * So the rule for the permission plugin is a file in that plugin, run here in the function's own scope.
 */
export function getPowerShellClaudeShellFunction(): string {
  return `if (($env:ORCA_CLAUDE_PROFILE_POINTER -or $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} -or $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}') -and
    (Get-Command claude -ea 0 | Select-Object -First 1 | Where-Object CommandType -in Application, ExternalScript)) {
function Global:claude {
    $names = 'CLAUDE_CONFIG_DIR', 'ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES', 'CLAUDE_CODE_PLUGIN_DIRS', 'CLAUDE_CODE_OAUTH_TOKEN'
    $saved = @{}
    foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
    try {
        if ($env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and !(Test-Path Env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES)) {
            $env:CLAUDE_CODE_FORCE_TERMINAL_IMAGES = '1'
        }
        $pointer = $env:ORCA_CLAUDE_PROFILE_POINTER
        $account = if ([IO.File]::Exists($pointer)) { [IO.File]::ReadAllText($pointer).TrimEnd() }
        $own = ("$env:ORCA_CLAUDE_USER_CONFIG_DIR" -replace '/', '\\').TrimEnd('\\')
        if (!$pointer -or (
            $env:CLAUDE_CONFIG_DIR -and $env:CLAUDE_CONFIG_DIR -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and
            (!$own -or ("$env:CLAUDE_CONFIG_DIR" -replace '/', '\\').TrimEnd('\\') -ne $own))) {
        } elseif (!$account) {
            Remove-Item Env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -ea 0
            if ($env:CLAUDE_CONFIG_DIR -and $env:ORCA_CLAUDE_USER_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR = $env:ORCA_CLAUDE_USER_CONFIG_DIR }
            else { Remove-Item Env:CLAUDE_CONFIG_DIR -ea 0 }
        } elseif (![IO.Path]::IsPathRooted($account)) {
            $global:LASTEXITCODE = 1
            return
        } else {
            $null = New-Item -ItemType Directory -Path $account -Force -ea 0
            Remove-Item Env:CLAUDE_CODE_OAUTH_TOKEN -ea 0
            $env:CLAUDE_CONFIG_DIR = $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR = $account
        }
        $plugin = $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}
        $config = ($env:CLAUDE_CONFIG_DIR, "$(($env:USERPROFILE, $HOME -match '.')[0])/.claude" -match '.')[0]
        $sep = [IO.Path]::PathSeparator
        $plugins = @("$env:CLAUDE_CODE_PLUGIN_DIRS".Split($sep) -match '.')
        if ($plugin -and $config -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $plugins -notcontains $plugin -and
            [IO.File]::Exists("$plugin/hooks/hooks.json") -and
            !(Select-String -Quiet '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' -LiteralPath "$config/settings.json" -ea 0)) {
            $env:CLAUDE_CODE_PLUGIN_DIRS = ($plugins += $plugin) -join $sep
        }
        $words = $args
        if ($permission = $env:${CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV}) {
            Get-Content -Raw -LiteralPath $permission/${CLAUDE_PERMISSION_LAUNCH_SCRIPT} -ea 0 | Invoke-Expression
        }
        $exe = (Get-Command claude -CommandType Application,ExternalScript -ea Stop | Select-Object -First 1).Source
        if ($exe -match '\\.(bat|cmd)$' -and $args -match '[\\r\\n]') {
            $dir = Split-Path $exe
            $exe = "$dir/node_modules/@anthropic-ai/claude-code/bin/claude.exe", "$dir/claude.ps1" | Where-Object { [IO.File]::Exists($_) } | Select-Object -First 1
            if (!$exe) { throw "The claude batch file in $dir cuts multi-line prompts" }
        }
        $argv = @(__OrcaEscapeNativeArgs $exe $args)
        if ($MyInvocation.ExpectingInput) { $input | & $exe @argv } else { & $exe @argv }
        $global:LASTEXITCODE = $LASTEXITCODE
    } catch { $global:LASTEXITCODE = 1; Write-Error $_ -ea Continue }
    finally {
        foreach ($name in $names) {
            if ($null -eq $saved[$name]) { Remove-Item -LiteralPath "Env:$name" -ea 0 }
            else { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
        }
    }
}
}
`
}

/** The posix and fish functions' rule for the permission plugin, over the variables of the function above. */
export function getPowerShellClaudePermissionScript(): string {
  return `$guard = '${CLAUDE_PERMISSION_GUARD_SKIP_ENV}'
$names += $guard
$saved[$guard] = [Environment]::GetEnvironmentVariable($guard)
if ($env:${CLAUDE_KEEP_PERMISSION_HOOK_ENV}) { Remove-Item Env:$guard -ea 0 }
$settings = "$config/settings.json"
$skip = [Environment]::GetEnvironmentVariable($guard) -match '^\\s*(1|true|yes|on)\\s*$'
if ($skip) {
    $mode = ''
    $option = ''
    $valued = Get-Content -LiteralPath "$permission/${CLAUDE_VALUE_OPTIONS_FILE}" -ea 0
    foreach ($word in $words) {
        if ($option) {
            if ($option -ceq '--permission-mode') { $mode = "$word" }
            $option = ''
        }
        elseif ("$word" -ceq '--') { break }
        elseif ("$word" -ceq '--dangerously-skip-permissions') { $mode = 'bypassPermissions'; break }
        elseif ($valued -ccontains "$word") { $option = "$word" }
        elseif ("$word" -clike '--permission-mode=*') { $mode = "$word".Substring('--permission-mode='.Length) }
    }
    $skip = if ($mode) { $mode -ceq 'bypassPermissions' }
        else { Select-String -CaseSensitive -Quiet '${bypassDefaultPattern(SPACE.perl)}' -LiteralPath $settings -ea 0 }
}
if ($skip) {
    $files = @($settings) + '${PROJECT_SETTINGS}'.Split()
    if ($sep -eq ':') {
        try {
            $root = git rev-parse --git-common-dir 2>$null
            $root = if ($root -cmatch '(^|/)\\.git$') { $root -creplace '\\.git$', '.' } else { git rev-parse --show-toplevel 2>$null }
            if ($root -and (Resolve-Path -LiteralPath $root).Path -ne $HOME) { $files += "$root/${LOCAL_SETTINGS}" }
        } catch {}
    }
    if (@(Get-Content -Raw -LiteralPath $files -ea 0) -replace '\\s' -cmatch '${CLAUDE_SKIP_OFF_PATTERN}') { $skip = $false }
}
if ($plugins -contains $plugin -and (Select-String -Quiet '"PermissionRequest"' -LiteralPath "$plugin/hooks/hooks.json" -ea 0)) { $skip = $true }
$plugins = @($plugins -ne $permission)
if (!$skip -and [IO.File]::Exists("$permission/hooks/hooks.json")) { $plugins += $permission }
$env:CLAUDE_CODE_PLUGIN_DIRS = $plugins -join $sep
`
}
