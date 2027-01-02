import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../../clipboard/remote-viewer-clipboard-env'
import {
  CODEX_KITTY_WINDOW_ID,
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'

export const CODEX_SHELL_FUNCTION_BINARY_ENV = 'ORCA_CODEX_BINARY'
export const CODEX_SHELL_FUNCTION_HELPER_NAME = '__orca_codex_launch'

// Embed launch-prep/--no-daemon wrappers on all hosts. Codex 0.156+ otherwise shares CODEX_HOME servers with the first tab’s Orca hooks/env and lifetime (#22873). agents/queue/--remote require sharing; any -c opts out.
const CODEX_SHARED_SERVER_ARGS = ['agents', 'queue', '--remote'] as const
export const CODEX_NO_DAEMON_SKIP_ARGS = [...CODEX_SHARED_SERVER_ARGS, '--no-daemon'] as const
const argPattern = (args: readonly string[]): string => `^(${args.join('|')}|--remote=.*)$`
const CODEX_SHARED_SERVER_ARG_PATTERN = argPattern(CODEX_SHARED_SERVER_ARGS)
const CODEX_NO_DAEMON_SKIP_ARG_PATTERN = argPattern(CODEX_NO_DAEMON_SKIP_ARGS)

/** Restore nonsecret Orca caller identity stripped by inherit=core (#25775). set overrides inherit/exclude but include_only still wins; never send tokens through locally readable argv. */
export const CODEX_COMMAND_IDENTITY_ENV_KEYS = [
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_USER_DATA_PATH'
] as const

// Blank Orca's clipboard marker for commands Codex runs: agy reads SSH_CONNECTION as a remote host and ignores its local login (#37723).
// Why set, not exclude: -c exclude would replace the user's own exclude list. Real SSH never reports port 0.
const CLEAR_SSH_MARKER_ARG = "shell_environment_policy.set.SSH_CONNECTION=''"
// Managed homes own auth.json; force file store inside the isolate gate (-c opts out of shared daemon, which reads config.toml).
const MANAGED_HOME_FILE_AUTH_STORE_ARG = 'cli_auth_credentials_store=file'
// The marker names an Orca account home at any path; Orca also pins homes that use the user's own login, maybe from the system keychain.
const ACCOUNT_HOME_MARKER = '.orca-managed-home'

// Skip apostrophes: TOML literals cannot hold them and Codex parse fallback may truncate paths; missing identity is safer than wrong identity.
const identitySetArg = (key: string, value: string): string =>
  `shell_environment_policy.set.${key}='${value}'`

export function getPosixCodexShellLaunchPreflight(): string {
  return `# Why: Orca routes full-path Codex launches through its own helper so user-defined
# codex functions/aliases stay untouched and never shadow a configured executable.
# Why the function reserved word: it suppresses alias expansion of the name.
function ${CODEX_SHELL_FUNCTION_HELPER_NAME} {
  local __orca_codex_target="\${${CODEX_SHELL_FUNCTION_BINARY_ENV}:-}"
  if [[ -n "\${${CODEX_SHELL_FUNCTION_BINARY_ENV}+x}" ]]; then
    unset ${CODEX_SHELL_FUNCTION_BINARY_ENV}
  fi
  # Standalone updates look for the installation under CODEX_HOME.
  if [[ $# == 1 ]] && [ "\${1:-}" = update ] && [[ -n "\${ORCA_CODEX_HOME:-}" && "\${HOME:-}" == /* ]] &&
    [ "\${CODEX_HOME:-}" = "$ORCA_CODEX_HOME" ]; then
    local __orca_update_binary="$__orca_codex_target"
    if [[ -z "$__orca_update_binary" ]]; then
      if [[ -n "\${ZSH_VERSION:-}" ]]; then
        __orca_update_binary="$(builtin whence -p codex 2>/dev/null || :)"
      else
        __orca_update_binary="$(builtin type -P codex 2>/dev/null || :)"
      fi
    fi
    # env treats a path containing '=' as an assignment and runs the next argument.
    if [[ "$__orca_update_binary" == /* && "$__orca_update_binary" != *'='* &&
          -x "$__orca_update_binary" && -x /usr/bin/env &&
          "$__orca_update_binary" -ef "$HOME/.codex/packages/standalone/current/bin/codex" ]]; then
      command /usr/bin/env -u CODEX_HOME -u ORCA_CODEX_HOME "$__orca_update_binary" "$@"
      return $?
    fi
  fi
  # Why local: zsh's warn_create_global warns for each global a function creates.
  local __orca_codex_arg __orca_codex_isolate="\${ORCA_CODEX_ISOLATE:-1}" __orca_codex_identity="\${ORCA_CODEX_ISOLATE:-1}"
  if [[ "\${${REMOTE_VIEWER_CLIPBOARD_ENV}:-}" == 1 && -z "\${SSH_CONNECTION+x}" && -z "\${SSH_TTY+x}" ]]; then
    local -x SSH_CONNECTION='${CODEX_REMOTE_VIEWER_SSH_CONNECTION}'
  fi
  if [[ -n "\${ORCA_CODEX_LAUNCH_PREFLIGHT:-}" && -x "\${ORCA_CODEX_LAUNCH_PREFLIGHT}" ]]; then
    "\${ORCA_CODEX_LAUNCH_PREFLIGHT}" agent hooks prepare-codex >/dev/null 2>&1 || :
  fi
  for __orca_codex_arg in "$@"; do
    case "$__orca_codex_arg" in
      --no-daemon) __orca_codex_isolate=0 ;;
      ${CODEX_SHARED_SERVER_ARGS.join('|')}|--remote=*) __orca_codex_isolate=0 __orca_codex_identity=0 ;;
    esac
  done
  if [[ "$__orca_codex_identity" != 0 ]]; then
${CODEX_COMMAND_IDENTITY_ENV_KEYS.map((key) => `    [[ -z "\${${key}:-}" || "\${${key}}" == *"'"* ]] || set -- -c "${identitySetArg(key, `\${${key}}`)}" "$@"`).join('\n')}
    [[ "\${SSH_CONNECTION:-}" != '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' ]] || set -- -c "${CLEAR_SSH_MARKER_ARG}" "$@"
    [[ -z "\${ORCA_CODEX_HOME:-}" || ( ! -f "\${ORCA_CODEX_HOME}/${ACCOUNT_HOME_MARKER}" && ! -f "\${ORCA_CODEX_HOME}/${ACCOUNT_HOME_MARKER}-linked" ) ]] || set -- -c "${MANAGED_HOME_FILE_AUTH_STORE_ARG}" "$@"
  fi
  # Why probe every launch: a cached answer goes stale across an upgrade, and 0.155 and older exit 2 on the flag.
  if [[ "$__orca_codex_isolate" != 0 ]]; then
    case "$(command "\${__orca_codex_target:-codex}" --help 2>/dev/null </dev/null)" in *--no-daemon*) set -- --no-daemon "$@" ;; esac
  fi
  if [[ "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' && -z "\${KITTY_WINDOW_ID+x}" ]]; then
    local -x KITTY_WINDOW_ID='${CODEX_KITTY_WINDOW_ID}'
  fi
  command "\${__orca_codex_target:-codex}" "$@"
}
# Why: a typed alias expands inside the shell, after pane launch prep.
# Why unalias inside the substitution: an alias named codex makes command -v
# report the alias text, and the subshell leaves the user's own alias intact.
# Why || : twice — zsh alone aborts inside the substitution, but every shell's
# assignment adopts its exit status, so an absent codex trips set -e in bash too.
__orca_codex_binary="$(unalias codex 2>/dev/null || :; command -v codex 2>/dev/null || :)"
# Why typeset -f: a user's own codex function wins; command -v prints its bare name, which -x tests against the cwd.
if ! typeset -f codex >/dev/null 2>&1 && [[ -n "\${__orca_codex_binary:-}" && -x "\${__orca_codex_binary}" ]]; then
  function codex {
    ${CODEX_SHELL_FUNCTION_HELPER_NAME} "$@"
  }
fi
unset __orca_codex_binary
`
}

export function getFishCodexShellLaunchPreflight(): string {
  return `# Preserve managed CODEX_HOME after user fish config.
test -n "$ORCA_CODEX_HOME"; and set -gx CODEX_HOME "$ORCA_CODEX_HOME"
function ${CODEX_SHELL_FUNCTION_HELPER_NAME}
  set -l __orca_codex_target codex
  if set -q ${CODEX_SHELL_FUNCTION_BINARY_ENV}
    if test -n "$${CODEX_SHELL_FUNCTION_BINARY_ENV}"
      set __orca_codex_target "$${CODEX_SHELL_FUNCTION_BINARY_ENV}"
    end
    set -e ${CODEX_SHELL_FUNCTION_BINARY_ENV}
  end
  if test "$argv[1]" = update && not set -q argv[2] &&
      test -n "$ORCA_CODEX_HOME" && test "$CODEX_HOME" = "$ORCA_CODEX_HOME" &&
      string match -q '/*' -- "$HOME"
    set -l binary "$__orca_codex_target"
    test "$binary" = codex; and set binary (command -s codex 2>/dev/null)
    set -l standalone "$HOME/.codex/packages/standalone/current/bin/codex"
    if test (count $binary) -eq 1 && string match -q '/*' -- "$binary" &&
        not string match -q '*=*' -- "$binary" && test -x "$binary" && test -x /usr/bin/env &&
        builtin test "$binary" -ef "$standalone" 2>/dev/null
      command /usr/bin/env -u CODEX_HOME -u ORCA_CODEX_HOME "$binary" $argv
      return $status
    end
  end
  if test -x "$ORCA_CODEX_LAUNCH_PREFLIGHT"
    command "$ORCA_CODEX_LAUNCH_PREFLIGHT" agent hooks prepare-codex >/dev/null 2>&1; or true
  end
  if test "$ORCA_CODEX_ISOLATE" != 0; and not string match -qr -- '${CODEX_SHARED_SERVER_ARG_PATTERN}' $argv
${CODEX_COMMAND_IDENTITY_ENV_KEYS.map((key) => `    test -n "$${key}"; and not string match -q -- "*'*" "$${key}"; and set argv -c "${identitySetArg(key, `$${key}`)}" $argv`).join('\n')}
    if test "$SSH_CONNECTION" = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}'; or begin; test "$${REMOTE_VIEWER_CLIPBOARD_ENV}" = 1; and not set -q SSH_CONNECTION; and not set -q SSH_TTY; end
      set argv -c "${CLEAR_SSH_MARKER_ARG}" $argv
    end
    test -n "$ORCA_CODEX_HOME"; and begin; test -f "$ORCA_CODEX_HOME/${ACCOUNT_HOME_MARKER}"; or test -f "$ORCA_CODEX_HOME/${ACCOUNT_HOME_MARKER}-linked"; end; and set argv -c "${MANAGED_HOME_FILE_AUTH_STORE_ARG}" $argv
  end
  if test "$ORCA_CODEX_ISOLATE" != 0; and not string match -qr -- '${CODEX_NO_DAEMON_SKIP_ARG_PATTERN}' $argv; and command "$__orca_codex_target" --help 2>/dev/null </dev/null | string match -q -- '*--no-daemon*'
    set argv --no-daemon $argv
  end
  # A top-level and-chain keeps -l scoped to this function on fish before 3.5.
  test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; and not set -q KITTY_WINDOW_ID; and set -lx KITTY_WINDOW_ID '${CODEX_KITTY_WINDOW_ID}'
  if test "$${REMOTE_VIEWER_CLIPBOARD_ENV}" = 1; and not set -q SSH_CONNECTION; and not set -q SSH_TTY
    set -lx SSH_CONNECTION '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}'
    command "$__orca_codex_target" $argv
  else
    command "$__orca_codex_target" $argv
  end
end
# Why captured: an unquoted (type -t codex) expands to zero words when codex is
# absent, leaving "test = file" — fish then errors instead of failing closed.
# Quoting in place is not the fix; fish never substitutes inside double quotes.
set -l __orca_codex_type (type -t codex 2>/dev/null)
if test "$__orca_codex_type" = file
  function codex
    ${CODEX_SHELL_FUNCTION_HELPER_NAME} $argv
  end
end
set -e __orca_codex_type`
}

// Keep the identity loop compact to share PowerShell’s command-line budget with startup commands.
export function getPowerShellCodexShellLaunchPreflight(): string {
  return `function Global:${CODEX_SHELL_FUNCTION_HELPER_NAME} {
    $e = $env:${CODEX_SHELL_FUNCTION_BINARY_ENV}
    if (Test-Path Env:${CODEX_SHELL_FUNCTION_BINARY_ENV}) {
        Remove-Item Env:${CODEX_SHELL_FUNCTION_BINARY_ENV} -ea 0
    }
    if ($e) {
        if (![IO.File]::Exists($e)) {
            $x = Get-Command $e -Type Application,ExternalScript -ea 0 | Select-Object -First 1 -Expand Source
            if ($x) { $e = $x }
        }
    } else {
        $e = Get-Command codex -Type Application,ExternalScript -ea 0 | Select-Object -First 1 -Expand Source
    }
    if (!$e) {
        Write-Error "codex executable not found"
        $global:__ox = $global:LASTEXITCODE = 127
        return
    }
    $f = @()
    # Why: execution policy can block npm's codex.ps1 shim, so run the Node entry point it wraps.
    if ($e -like '*.ps1') {
        $d = Split-Path $e
        $j = "$d/node_modules/@openai/codex/bin/codex.js"
        if (Test-Path -LiteralPath $j) {
            $e = if (Test-Path -LiteralPath "$d/node.exe") { "$d/node.exe" } else { 'node.exe' }
            $f = @($j)
        }
    }
    # Why try/catch: under the user's $ErrorActionPreference = 'Stop', a failing prep or probe must not abort the launch.
    if ($env:ORCA_CODEX_LAUNCH_PREFLIGHT) {
        try {
            & $env:ORCA_CODEX_LAUNCH_PREFLIGHT agent hooks prepare-codex *> $null
        } catch {
        }
    }
    $i = $env:ORCA_CODEX_ISOLATE -ne '0' -and !($args -cmatch '${CODEX_SHARED_SERVER_ARG_PATTERN}')
    if ($i -and $args -cnotcontains '--no-daemon') {
        try {
            if ((& $e @f --help 2>$null) -match '--no-daemon') {
                $f += '--no-daemon'
            }
        } catch {
        }
    }
    $r = $env:${REMOTE_VIEWER_CLIPBOARD_ENV} -eq '1' -and !(Test-Path Env:SSH_CONNECTION) -and !(Test-Path Env:SSH_TTY)
    $c = @()
    if ($i) {
        foreach ($k in ${CODEX_COMMAND_IDENTITY_ENV_KEYS.map((key) => `'${key}'`).join(',')}) { $v = [Environment]::GetEnvironmentVariable($k); if ($v -and !$v.Contains("'")) { $c += '-c', "${identitySetArg('$k', '$v')}" } }
        if ($r -or $env:SSH_CONNECTION -ceq '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}') { $c += '-c', "${CLEAR_SSH_MARKER_ARG}" }
        $m = "$env:ORCA_CODEX_HOME/${ACCOUNT_HOME_MARKER}"
        if ($env:ORCA_CODEX_HOME -and (Test-Path -LiteralPath $m, "$m-linked") -eq $true) { $c += '-c', '${MANAGED_HOME_FILE_AUTH_STORE_ARG}' }
    }
    $a = @(__OrcaEscapeNativeArgs $e ($c + $args))
    if ($r) { $env:SSH_CONNECTION = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' }
    $w = $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and !(Test-Path Env:KITTY_WINDOW_ID)
    if ($w) { $env:KITTY_WINDOW_ID = '${CODEX_KITTY_WINDOW_ID}' }
    # Why: a native command inside a function never sees the function's pipeline input on its own.
    try {
        # A program that fails to start leaves the previous native exit code in place.
        $global:LASTEXITCODE = 1
        if ($MyInvocation.ExpectingInput) {
            $input | & $e @f @a
        } else {
            & $e @f @a
        }
    } finally {
        if ($r) { Remove-Item Env:SSH_CONNECTION }
        if ($w) { Remove-Item Env:KITTY_WINDOW_ID }
    }
    $global:__ox = $global:LASTEXITCODE = $LASTEXITCODE
}
if (Get-Command codex -ea 0 | Select-Object -First 1 | Where-Object CommandType -in Application, ExternalScript) {
    function Global:codex {
        if ($MyInvocation.ExpectingInput) { $input | ${CODEX_SHELL_FUNCTION_HELPER_NAME} @args } else { ${CODEX_SHELL_FUNCTION_HELPER_NAME} @args }
    }
}`
}
