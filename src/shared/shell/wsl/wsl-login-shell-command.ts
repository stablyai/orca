import { getFishClaudeShellFunction } from '../launch/agents/claude-shell-function'
import { getFishCodexShellLaunchPreflight } from '../launch/agents/codex-shell-function'
import { FISH_CWD_REPORT_BLOCK } from '../fish-cwd-report'
import { buildPosixStdoutFence, type PosixStdoutFence } from '../launch/posix-stdout-fence'
import { quotePosixShell } from '../launch/shell-argument-quoting'
import { WSL_POLYTOKEN_CAPTURE, WSL_POLYTOKEN_FISH_RESTORE } from './wsl-polytoken-profile'
import { wslShellExitMarkerPrintf } from './wsl-shell-exit-marker'

/** Use --exec to preserve guest argv. WSL’s -- expands $name even without a shell, corrupting scripts such as awk field references; host escaping cannot reliably prevent it. */
export function buildWslExecArgs(
  distro: string | undefined,
  shellArgs: readonly string[],
  options: { user?: string } = {}
): string[] {
  return [
    ...(distro ? ['-d', distro] : []),
    ...(options.user ? ['-u', options.user] : []),
    '--exec',
    ...shellArgs
  ]
}

type WslLoginShellOptions = { loadFishEnvironment?: boolean }

export function buildWslLoginShellCommand(command: string, options?: WslLoginShellOptions): string {
  const quotedCommand = quotePosixShell(command)
  return [
    '_orca_wsl_shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    '  _orca_wsl_shell="${SHELL:-/bin/bash}"',
    'fi',
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    '  _orca_wsl_shell=/bin/sh',
    'fi',
    '_orca_wsl_shell_name=$(basename "$_orca_wsl_shell" | tr "[:upper:]" "[:lower:]")',
    'case "$_orca_wsl_shell_name" in',
    `  sh|dash) exec "$_orca_wsl_shell" -lc ${quotedCommand} ;;`,
    `  bash|zsh|ksh|mksh|ash) exec "$_orca_wsl_shell" -ilc ${quotedCommand} ;;`,
    // Pass the POSIX probe as data, not Fish syntax.
    ...(options?.loadFishEnvironment
      ? [`  fish) exec "$_orca_wsl_shell" -ilc 'exec /bin/sh -c "$argv[1]"' ${quotedCommand} ;;`]
      : []),
    `  *) exec /bin/sh -lc ${quotedCommand} ;;`,
    'esac'
  ].join('\n')
}

export type WslCapturedLoginShellCommand = PosixStdoutFence

/** Use interactive bash/zsh login rc files for the user’s PATH, then fence stdout to exclude distro rc/motd chatter. */
export function buildWslCapturedLoginShellCommand(
  command: string,
  nonce?: string,
  options?: WslLoginShellOptions
): WslCapturedLoginShellCommand {
  const fence = buildPosixStdoutFence(command, 'WSL', nonce)
  return { ...fence, command: buildWslLoginShellCommand(fence.command, options) }
}

/** A bridge fish pane's `-C`: run after the user's config.fish, so it adds and never replaces. */
export function getWslFishInitCommand(): string {
  return `${WSL_POLYTOKEN_FISH_RESTORE}\n${getFishCodexShellLaunchPreflight()}${getFishClaudeShellFunction()}\n${FISH_CWD_REPORT_BLOCK}\n${WSL_FISH_SHELL_EXIT_MARKER}`
}

// `exit` reports its status so the host can tell fish's own exit from the distro stopping, then
// exits with that same status. Ctrl-D, signals and a terminate never run it. A user's own `exit`
// function stays. No report from a command substitution, a signal or event handler, or an exit
// fish would refuse (jobs left, or more than one argument). A handler counts when any caller frame
// is a function `functions --handlers` lists: a user's HUP handler that exits is a hangup.
const WSL_FISH_SHELL_EXIT_MARKER = `if set -q fish_pid; and not functions -q exit
    function exit
        set -l __orca_status $status
        if test (count $argv) -gt 1
            builtin exit $argv
            return
        end
        set -q argv[1]; and set __orca_status $argv[1]
        set -l __orca_handlers (functions --handlers 2>/dev/null | string replace -rf '^\\S+ (\\S+)$' '$1')
        set -l __orca_in_handler
        for __orca_frame in (status stack-trace | string replace -rf "^in function '([^']*)'.*" '$1')[2..-1]
            contains -- $__orca_frame $__orca_handlers; and set __orca_in_handler 1
        end
        if not status is-command-substitution; and not jobs -q; and not set -q __orca_in_handler[1]
            and string match -qr '^[0-9]+$' -- $__orca_status
            ${wslShellExitMarkerPrintf('$__orca_status')}
        end
        builtin exit $__orca_status
    end
end`

// Mirrors the host scanner's OSC 777 ready marker; shared code cannot import the main-process constant.
const WSL_SHELL_READY_MARKER_PRINTF = 'printf "\\033]777;orca-shell-ready\\007"'

/**
 * When the host asks for readiness (ORCA_SHELL_FEATURES has `ready`), the bash/zsh wrapper emits the
 * marker at its first prompt. A guest shell with no such wrapper (fish, sh, unknown shells, or a root
 * the guest cannot reach) gets the marker from this script instead, so a held startup command never
 * waits for the host's timeout: fish after its config via -C, the others right before exec.
 */
export function buildWslInteractiveLoginShellCommand(): string {
  return [
    '_orca_wsl_shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    '  _orca_wsl_shell="${SHELL:-/bin/bash}"',
    'fi',
    'if [ -z "$_orca_wsl_shell" ] || [ ! -x "$_orca_wsl_shell" ]; then',
    '  _orca_wsl_shell=/bin/sh',
    'fi',
    WSL_POLYTOKEN_CAPTURE,
    '_orca_shell_ready_root=""',
    // Use the host-published content-addressed wrapper root, /p-translated by WSLENV. Retain userData fallback for older hosts.
    'if [ -n "${ORCA_SHELL_READY_ROOT:-}" ]; then',
    '  _orca_shell_ready_root="${ORCA_SHELL_READY_ROOT%/}"',
    'elif [ -n "${ORCA_USER_DATA_PATH:-}" ]; then',
    '  _orca_shell_ready_root="${ORCA_USER_DATA_PATH%/}/shell-ready"',
    'fi',
    '_orca_ready_pending=""',
    'case ",${ORCA_SHELL_FEATURES:-}," in',
    '  *,ready,*) _orca_ready_pending=1 ;;',
    'esac',
    '_orca_wsl_shell_name=$(basename "$_orca_wsl_shell" | tr "[:upper:]" "[:lower:]")',
    'case "$_orca_wsl_shell_name" in',
    '  bash)',
    '    if [ -n "${_orca_shell_ready_root:-}" ] && [ -f "${_orca_shell_ready_root}/bash/rcfile" ]; then',
    '      _orca_save_polytoken_profile',
    '      exec "$_orca_wsl_shell" --rcfile "${_orca_shell_ready_root}/bash/rcfile"',
    '    fi',
    '    ;;',
    // A WSL fish pane gets its agent wrappers and cwd hook here, without a shell-ready wrapper.
    // fish before 2.7 rejects -C and would fail the pane; it starts plain.
    // fish 2.x prints --version to stderr, so both streams are read.
    '  fish)',
    '    _orca_fish_version=$("$_orca_wsl_shell" --version 2>&1)',
    '    case "${_orca_fish_version##*version }" in',
    '      [01].*|2.[0-6]|2.[0-6].*) ;;',
    '      *)',
    '        _orca_save_polytoken_profile',
    '        _orca_fish_ready=""',
    '        if [ -n "$_orca_ready_pending" ]; then',
    `          _orca_fish_ready=${quotePosixShell(`\n${WSL_SHELL_READY_MARKER_PRINTF}\n`)}`,
    '          unset ORCA_SHELL_FEATURES',
    '        fi',
    `        exec "$_orca_wsl_shell" -l -C ${quotePosixShell(getWslFishInitCommand())}"$_orca_fish_ready"`,
    '        ;;',
    '    esac',
    '    ;;',
    '  zsh)',
    '    if [ -n "${_orca_shell_ready_root:-}" ] && [ -d "${_orca_shell_ready_root}/zsh" ]; then',
    '      _orca_save_polytoken_profile',
    '      export ZDOTDIR="${_orca_shell_ready_root}/zsh"',
    // zsh's wrapper does only what is listed, and the host can't know the guest's shell to list it.
    // A pane with neither stays free of OSC 133, as a plain zsh pane is on the host.
    // Without a chosen account the host passes the guest's own ~/.codex; .zshrc may name another.
    '      _orca_codex_chosen="${ORCA_CODEX_HOME:-}"',
    '      if [ "$_orca_codex_chosen" = "${HOME%/}/.codex" ]; then _orca_codex_chosen=""; fi',
    '      if [ -n "${_orca_ready_pending}${_orca_codex_chosen}${ORCA_OPENCODE_CONFIG_DIR:-}${ORCA_OMP_STATUS_EXTENSION:-}" ]; then',
    '        export ORCA_SHELL_FEATURES="overlay,markers${_orca_ready_pending:+,ready}"',
    '        if [ -z "$_orca_codex_chosen" ]; then ORCA_SHELL_FEATURES="$ORCA_SHELL_FEATURES,user-codex-home"; fi',
    '      fi',
    '      _orca_ready_pending=""',
    '    fi',
    '    ;;',
    // Why ENV: dash has no rcfile flag or prompt hook; an interactive sh reads $ENV after ~/.profile.
    // The shell expands ENV's value, so a root containing $, ` or \ is skipped, never mangled.
    '  sh|dash|ash)',
    '    if [ -n "${_orca_shell_ready_root:-}" ] && [ -f "${_orca_shell_ready_root}/sh/env" ]; then',
    '      case "$_orca_shell_ready_root" in',
    "        *'$'*|*'`'*|*'\\'*) ;;",
    '        *)',
    // A profile can replace ENV and bypass our restore. Keep the original exports as a fallback.
    '          _orca_save_polytoken_profile keep',
    '          if [ -n "${ENV+x}" ]; then export ORCA_WSL_USER_ENV="$ENV"; fi',
    '          export ENV="${_orca_shell_ready_root}/sh/env"',
    '          ;;',
    '      esac',
    '    fi',
    '    ;;',
    'esac',
    'if [ -n "$_orca_ready_pending" ]; then',
    '  unset ORCA_SHELL_FEATURES',
    `  ${WSL_SHELL_READY_MARKER_PRINTF}`,
    'fi',
    'exec "$_orca_wsl_shell" -l'
  ].join('\n')
}
