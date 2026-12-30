export const POSIX_AGY_FUNCTION = `
if [ -n "\${ORCA_AGY_LAUNCHER:-}" ] && ! typeset -f agy >/dev/null 2>&1 && ! alias agy >/dev/null 2>&1; then
  function agy {
    local __orca_agydir
    __orca_agydir="$("$ORCA_AGY_LAUNCHER" __agy-profile "$@")" || return
    if [ -z "$__orca_agydir" ]; then command agy "$@"; return; fi
    ( unset -f agy env 2>/dev/null || :; exec env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy --gemini_dir "$HOME/.gemini" --app_data_dir "$__orca_agydir" "$@" )
  }
fi
`

export const FISH_AGY_FUNCTION = `
if test -n "$ORCA_AGY_LAUNCHER"; and not functions -q agy; and not abbr -q agy
  function agy
    set -l dir (command "$ORCA_AGY_LAUNCHER" __agy-profile $argv)
    or return 1
    if test -z "$dir"
      command agy $argv
    else
      command env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy --gemini_dir "$HOME/.gemini" --app_data_dir "$dir" $argv
    end
  end
end
`
