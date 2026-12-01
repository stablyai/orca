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

/** Re-read account selection on every launch in Orca-routed panes with a real claude binary. Missing/empty pointer restores the user’s config; another pane override wins. Create account homes without a login silently and preserve Anthropic auth. Refuse nonabsolute pointers rather than run under the wrong account. */
export function getPosixClaudeShellFunction(): string {
  return `__orca_claude_binary="$(unalias claude 2>/dev/null || :; command -v claude 2>/dev/null || :)"
# Why typeset -f: a user's own claude function wins; command -v prints its bare name, which -x tests against the cwd.
if ! typeset -f claude >/dev/null 2>&1 && [[ -n "\${__orca_claude_binary:-}" && -x "\${__orca_claude_binary}" ]] &&
   [[ -n "\${ORCA_CLAUDE_PROFILE_POINTER:-}" || -n "\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" || -n "\${${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}:-}" || -n "\${${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}:-}" || -n "\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}" || "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' ]]; then
  # Why: suppress Orca plugins only for refused config folders and restore eligible ones when switching to an allowed account.
  function __orca_claude_plugins_for {
    local __orca_hook="\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-\${${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}:-}}"
    local __orca_view="\${${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}:-}"
    local __orca_sep=':' __orca_target="\${1:-\${HOME:-}/.claude}" __orca_match __orca_refused_list __orca_refused=0
    local __orca_rest __orca_item __orca_kept __orca_cur __orca_norm __orca_seg
    __orca_claude_plugins_set=0
    __orca_claude_plugins=
    __orca_claude_config_dir=
    # Fast path: avoid normalization and subprocesses when no refusal or plugin restoration applies.
    if [ -z "\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}" ] && [ -z "$__orca_view" ] &&
       { [ -z "$1" ] || [ "$1" = "$2" ] || [ -z "$__orca_hook" ]; }; then
      return 0
    fi
    # Why: a Windows path means a Windows Claude (including Git Bash), which splits this list on semicolons.
    case "\${__orca_hook:-\${__orca_view:-\${ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR:-\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}}}}" in [A-Za-z]:*) __orca_sep=';' ;; esac
    if [ -n "\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}" ]; then
      if [ "$__orca_sep" = ';' ]; then
        if command -v cygpath >/dev/null 2>&1; then
          __orca_target="$(cygpath -wa -- "$__orca_target" 2>/dev/null || printf '%s' "$__orca_target")"
        fi
        __orca_match="$(printf '%s' "$__orca_target" | tr '/[:upper:]' '\\\\[:lower:]')"
        while [ "\${#__orca_match}" -gt 3 ] && [ "\${__orca_match%\\\\}" != "$__orca_match" ]; do
          __orca_match="\${__orca_match%\\\\}"
        done
        __orca_refused_list="$(printf '%s' "\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}" | tr '/[:upper:]' '\\\\[:lower:]')"
      else
        case "$__orca_target" in
          /*) ;;
          *) __orca_target="$PWD/$__orca_target" ;;
        esac
        __orca_norm=
        __orca_rest="$__orca_target/"
        while [ -n "$__orca_rest" ]; do
          __orca_seg="\${__orca_rest%%/*}"
          __orca_rest="\${__orca_rest#*/}"
          case "$__orca_seg" in
            ''|'.') ;;
            '..') __orca_norm="\${__orca_norm%/*}" ;;
            *) __orca_norm="$__orca_norm/$__orca_seg" ;;
          esac
        done
        __orca_match="\${__orca_norm:-/}"
        __orca_refused_list="\${${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}:-}"
      fi
      case "$__orca_sep$__orca_refused_list$__orca_sep" in
        *"$__orca_sep$__orca_match$__orca_sep"*) __orca_refused=1 ;;
      esac
    fi
    if [ "$__orca_refused" -eq 1 ]; then
      __orca_rest="\${CLAUDE_CODE_PLUGIN_DIRS:-}"
      __orca_kept=
      while [ -n "$__orca_rest" ]; do
        case "$__orca_rest" in
          *"$__orca_sep"*) __orca_item="\${__orca_rest%%"$__orca_sep"*}"; __orca_rest="\${__orca_rest#*"$__orca_sep"}" ;;
          *) __orca_item="$__orca_rest"; __orca_rest= ;;
        esac
        if [ -n "$__orca_item" ] &&
           [ "$__orca_item" != "\${ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR:-}" ] &&
           [ "$__orca_item" != "\${${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}:-}" ] &&
           [ "$__orca_item" != "\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" ] &&
           [ "$__orca_item" != "\${${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}:-}" ]; then
          __orca_kept="\${__orca_kept:+$__orca_kept$__orca_sep}$__orca_item"
        else
          [ -z "$__orca_item" ] || __orca_claude_plugins_set=1
        fi
      done
      if [ "$__orca_claude_plugins_set" -eq 1 ]; then
        __orca_claude_plugins="$__orca_kept"
      fi
      return 0
    fi
    __orca_cur="\${CLAUDE_CODE_PLUGIN_DIRS:-}"
    if [ -n "$__orca_view" ] && [ -f "$__orca_view/.claude-plugin/plugin.json" ]; then
      case "$__orca_sep$__orca_cur$__orca_sep" in
        *"$__orca_sep$__orca_view$__orca_sep"*) ;;
        *) __orca_cur="\${__orca_cur:+$__orca_cur$__orca_sep}$__orca_view"; __orca_claude_plugins_set=1 ;;
      esac
      __orca_claude_config_dir="\${1:-$__orca_target}"
    fi
    # Why: a config folder Orca never hooked gets Orca's hooks from its plugin; one already carrying them would post twice.
    if [ -n "$1" ] && [ "$1" != "$2" ] && [ -n "$__orca_hook" ] && [ -f "$__orca_hook/hooks/hooks.json" ]; then
      case "$__orca_sep$__orca_cur$__orca_sep" in
        *"$__orca_sep$__orca_hook$__orca_sep"*) ;;
        *)
          if ! grep -qsE '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' "$1/settings.json"; then
            __orca_cur="\${__orca_cur:+$__orca_cur$__orca_sep}$__orca_hook"
            __orca_claude_plugins_set=1
          fi
          ;;
      esac
    fi
    if [ "$__orca_claude_plugins_set" -eq 1 ]; then
      __orca_claude_plugins="$__orca_cur"
    fi
  }
  function claude {
    local __orca_claude_home __orca_claude_pointer="\${ORCA_CLAUDE_PROFILE_POINTER:-}" __orca_claude_plugins __orca_claude_plugins_set=0 __orca_claude_config_dir
    if [[ "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' && -z "\${CLAUDE_CODE_FORCE_TERMINAL_IMAGES+x}" ]]; then
      local -x CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1
    fi
    if [ -z "$__orca_claude_pointer" ]; then
      __orca_claude_plugins_for "\${CLAUDE_CONFIG_DIR:-}" "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}"
      if [ "$__orca_claude_plugins_set" -eq 1 ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      if [ -n "$__orca_claude_config_dir" ]; then local -x ORCA_CLAUDE_CONFIG_DIR="$__orca_claude_config_dir"; fi
      command claude "$@"; return
    fi
    # Why: a WSL pane's pointer is relative to the guest home, which the host cannot know at spawn.
    case "$__orca_claude_pointer" in '~/'*) __orca_claude_pointer="\${HOME:-}/\${__orca_claude_pointer#??}" ;; esac
    __orca_claude_home="$(cat "$__orca_claude_pointer" 2>/dev/null || :)"
    if [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ "$CLAUDE_CONFIG_DIR" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] &&
      { [ -z "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ] || [ "\${CLAUDE_CONFIG_DIR%/}" != "\${ORCA_CLAUDE_USER_CONFIG_DIR%/}" ]; }; then
      __orca_claude_plugins_for "$CLAUDE_CONFIG_DIR" "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}"
      if [ "$__orca_claude_plugins_set" -eq 1 ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      if [ -n "$__orca_claude_config_dir" ]; then local -x ORCA_CLAUDE_CONFIG_DIR="$__orca_claude_config_dir"; fi
      command claude "$@"; return
    fi
    # Why exec: bash can keep the subshell leading Claude's foreground group; zsh exec runs functions, hence unset -f.
    # Why: Orca's value replaced the user's own at spawn, so System default restores theirs.
    if [ -z "$__orca_claude_home" ] && [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -n "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ]; then
      __orca_claude_plugins_for "$ORCA_CLAUDE_USER_CONFIG_DIR" ""
      ( unset ORCA_CLAUDE_INJECTED_CONFIG_DIR; export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR"
        [ "$__orca_claude_plugins_set" -ne 1 ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
        [ -z "$__orca_claude_config_dir" ] || export ORCA_CLAUDE_CONFIG_DIR="$__orca_claude_config_dir"
        unset -f claude; exec claude "$@" ); return
    fi
    if [ -z "$__orca_claude_home" ]; then
      __orca_claude_plugins_for "" ""
      ( unset CLAUDE_CONFIG_DIR ORCA_CLAUDE_INJECTED_CONFIG_DIR
        [ "$__orca_claude_plugins_set" -ne 1 ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
        [ -z "$__orca_claude_config_dir" ] || export ORCA_CLAUDE_CONFIG_DIR="$__orca_claude_config_dir"
        unset -f claude; exec claude "$@" ); return
    fi
    case "$__orca_claude_home" in /*|[A-Za-z]:*) ;; *) return 1 ;; esac
    # Why -m 700: matches the folder Orca's setup creates; a credentials folder stays private.
    [ -d "$__orca_claude_home" ] || mkdir -p -m 700 -- "$__orca_claude_home" 2>/dev/null
    __orca_claude_plugins_for "$__orca_claude_home" "$__orca_claude_home"
    ( export CLAUDE_CONFIG_DIR="$__orca_claude_home" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$__orca_claude_home"
      [ "$__orca_claude_plugins_set" -ne 1 ] || export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"
      [ -z "$__orca_claude_config_dir" ] || export ORCA_CLAUDE_CONFIG_DIR="$__orca_claude_config_dir"
      unset -f claude; exec claude "$@" )
  }
fi
unset __orca_claude_binary
`
}

/** Leading newline separates the preceding codex fragment, which has no trailing newline. */
export function getFishClaudeShellFunction(): string {
  return `
set -l __orca_claude_type (type -t claude 2>/dev/null)
if test "$__orca_claude_type" = file; and begin; test -n "$ORCA_CLAUDE_PROFILE_POINTER"; or test -n "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"; or test -n "$${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}"; or test -n "$${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}"; or test -n "$${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}"; or test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; end
  # Why: suppress Orca plugins only for refused config folders and restore eligible ones when switching to an allowed account.
  function __orca_claude_plugins_for
    set -l explicit_dir "$argv[1]"
    set -l injected_dir "$argv[2]"
    set -l hook "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"
    test -z "$hook"; and set hook "$${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}"
    set -l view "$${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}"
    set -l sep ':'
    set -l probe_path "$hook"
    test -z "$probe_path"; and set probe_path "$view"
    test -z "$probe_path"; and set probe_path "$ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR"
    test -z "$probe_path"; and set probe_path "$${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}"
    string match -qr '^[A-Za-z]:' -- "$probe_path"; and set sep ';'
    set -l target "$explicit_dir"
    test -z "$target"; and set target "$HOME/.claude"
    set -l refused 0
    if test -n "$${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}"
      set -l match_target "$target"
      if not string match -qr '^(/|[A-Za-z]:)' -- "$match_target"
        set match_target "$PWD/$match_target"
      end
      if type -q path
        set match_target (path normalize -- "$match_target")
      end
      set match_target (string replace -r '/+$' '' -- "$match_target")
      test -z "$match_target"; and set match_target '/'
      contains -- "$match_target" (string split -- $sep "$${CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV}"); and set refused 1
    end
    set -l current (string split -- $sep "$CLAUDE_CODE_PLUGIN_DIRS")
    set -l kept
    if test "$refused" -eq 1
      set -l changed 0
      for item in $current
        test -z "$item"; and continue
        if test "$item" = "$ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR"; or test "$item" = "$${CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV}"; or test "$item" = "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"; or test "$item" = "$${CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV}"
          set changed 1
        else
          set -a kept "$item"
        end
      end
      test "$changed" -eq 1; and printf 'SET:%s\\n' (string join -- $sep $kept)
      return 0
    end
    for item in $current
      test -n "$item"; and set -a kept "$item"
    end
    set -l changed 0
    if test -n "$view"; and test -f "$view/.claude-plugin/plugin.json"
      if not contains -- "$view" $kept
        set -a kept "$view"
        set changed 1
      end
      set -l cfg "$explicit_dir"
      test -z "$cfg"; and set cfg "$target"
      printf 'CFG:%s\\n' "$cfg"
    end
    if test -n "$explicit_dir"; and test "$explicit_dir" != "$injected_dir"; and test -n "$hook"; and test -f "$hook/hooks/hooks.json"
      if not contains -- "$hook" $kept
        if not begin; test -f "$explicit_dir/settings.json"; and string match -qr -- '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' < "$explicit_dir/settings.json"; end
          set -a kept "$hook"
          set changed 1
        end
      end
    end
    test "$changed" -eq 1; and printf 'SET:%s\\n' (string join -- $sep $kept)
  end
  # Why helper env args: fish \`set -lx\` inside a \`for\` block expires when the loop ends; pass overrides on \`command env\`.
  function __orca_claude_env_args
    set -l out
    for line in (__orca_claude_plugins_for "$argv[1]" "$argv[2]")
      if string match -q 'SET:*' -- "$line"
        set -a out "CLAUDE_CODE_PLUGIN_DIRS="(string sub -s 5 -- "$line")
      else if string match -q 'CFG:*' -- "$line"
        set -a out "ORCA_CLAUDE_CONFIG_DIR="(string sub -s 5 -- "$line")
      end
    end
    test (count $out) -gt 0; and printf '%s\\n' $out
  end
  function claude
    test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; and not set -q CLAUDE_CODE_FORCE_TERMINAL_IMAGES; and set -lx CLAUDE_CODE_FORCE_TERMINAL_IMAGES 1
    if test -z "$ORCA_CLAUDE_PROFILE_POINTER"
      set -l extra (__orca_claude_env_args "$CLAUDE_CONFIG_DIR" "$ORCA_CLAUDE_INJECTED_CONFIG_DIR")
      if test (count $extra) -gt 0
        command env $extra claude $argv
      else
        command claude $argv
      end
      return $status
    end
    # Why: a WSL pane's pointer is relative to the guest home, which the host cannot know at spawn.
    set -l pointer (string replace -r '^~/' "$HOME/" -- "$ORCA_CLAUDE_PROFILE_POINTER")
    set -l profile (cat "$pointer" 2>/dev/null)
    set -l own (string trim -r -c / -- "$ORCA_CLAUDE_USER_CONFIG_DIR")
    set -l current (string trim -r -c / -- "$CLAUDE_CONFIG_DIR")
    if test -n "$CLAUDE_CONFIG_DIR"; and test "$CLAUDE_CONFIG_DIR" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and begin; test -z "$own"; or test "$current" != "$own"; end
      set -l extra (__orca_claude_env_args "$CLAUDE_CONFIG_DIR" "$ORCA_CLAUDE_INJECTED_CONFIG_DIR")
      if test (count $extra) -gt 0
        command env $extra claude $argv
      else
        command claude $argv
      end
      return $status
    end
    # Why command env: a user env function (e.g. grc's) pipes stdout, so Claude would start in --print mode.
    if test -z "$profile"; and test -n "$CLAUDE_CONFIG_DIR"; and test -n "$ORCA_CLAUDE_USER_CONFIG_DIR"
      set -l extra (__orca_claude_env_args "$ORCA_CLAUDE_USER_CONFIG_DIR" "")
      command env -u ORCA_CLAUDE_INJECTED_CONFIG_DIR CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" $extra claude $argv
      return $status
    end
    if test -z "$profile"
      set -l extra (__orca_claude_env_args "" "")
      command env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR $extra claude $argv
      return $status
    end
    if not string match -qr '^(/|[A-Za-z]:)' -- "$profile"
      return 1
    end
    test -d "$profile"; or mkdir -p -m 700 -- "$profile" 2>/dev/null
    set -l extra (__orca_claude_env_args "$profile" "$profile")
    command env CLAUDE_CONFIG_DIR="$profile" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$profile" $extra claude $argv
  end
end
set -e __orca_claude_type
`
}

export { getPowerShellClaudeShellFunction } from './claude-powershell-shell-function'
