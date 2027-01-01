export const POSIX_AGY_FUNCTION = `
if [ -n "\${ORCA_AGY_LAUNCHER:-}" ]; then
  __orca_agybinary="$(unalias agy 2>/dev/null || :; command -v agy 2>/dev/null || :)"
  if [[ "\${ORCA_AGY_SELECTED:-}" == 1 ]]; then
    case "$(alias agy 2>/dev/null || :)" in
      "alias agy='/"*|"agy='/"*|agy=/*) printf '%s\\n' 'This custom agy command runs on the computer’s own login.' >&2 ;;
    esac
  fi
  unset ORCA_AGY_SELECTED
  if ! typeset -f agy >/dev/null 2>&1 && [[ -n "$__orca_agybinary" && -x "$__orca_agybinary" ]]; then
    function agy {
      local __orca_agydir
      __orca_agydir="$("$ORCA_AGY_LAUNCHER" __agy-profile "$@")" || return
      if [ -z "$__orca_agydir" ]; then command "agy" "$@"; return; fi
      ( unset -f agy env 2>/dev/null || :; exec env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy --gemini_dir "$HOME/.gemini" --app_data_dir "$__orca_agydir" "$@" )
    }
  fi
  unset __orca_agybinary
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
