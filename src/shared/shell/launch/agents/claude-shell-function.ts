import {
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../../terminal/images/terminal-image-protocol'
import {
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_MANAGED_HOOK_COMMAND_PATTERN,
  CLAUDE_REFUSED_CONFIG_DIRS_ENV
} from '../../../agent-hook-listener/providers/claude/claude-hook-plugin'

/** Re-read account selection on every launch in Orca-routed panes with a real claude binary. Missing/empty pointer restores the user’s config; another pane override wins. Create account homes without a login silently and preserve Anthropic auth. Refuse nonabsolute pointers rather than run under the wrong account. */
export function getPosixClaudeShellFunction(): string {
  return `__orca_claude_binary="$(unalias claude 2>/dev/null || :; command -v claude 2>/dev/null || :)"
# Why typeset -f: a user's own claude function wins; command -v prints its bare name, which -x tests against the cwd.
if ! typeset -f claude >/dev/null 2>&1 && [[ -n "\${__orca_claude_binary:-}" && -x "\${__orca_claude_binary}" ]] &&
   [[ -n "\${ORCA_CLAUDE_PROFILE_POINTER:-}" || -n "\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" || -n "\${${CLAUDE_REFUSED_CONFIG_DIRS_ENV}:-}" || "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' ]]; then
  function __orca_claude_norm {
    local __orca_p="$1"
    if [ -n "$__orca_win" ]; then __orca_p="\${__orca_p//\\\\//}"; fi
    while [ "\${#__orca_p}" -gt 1 ] && [ "\${__orca_p%/}" != "$__orca_p" ]; do __orca_p="\${__orca_p%/}"; done
    if [ -n "$__orca_win" ]; then
      case "$__orca_p" in [A-Za-z]:/*|[A-Za-z]:) __orca_p="/\${__orca_p%%:*}\${__orca_p#??}" ;; esac
      if [ "\${BASH_VERSINFO[0]:-0}" -ge 4 ]; then eval '__orca_p="\${__orca_p,,}"'
      elif [ -n "\${ZSH_VERSION:-}" ]; then eval '__orca_p="\${__orca_p:l}"'
      fi
    fi
    __orca_norm="$__orca_p"
  }
  # Why: strip only Orca's plugin dirs when the resolved account refuses sideloaded plugins; otherwise ensure Orca's dirs are present.
  function __orca_claude_plugins_for {
    local __orca_plugin="\${${CLAUDE_HOOK_PLUGIN_DIR_ENV}:-}" __orca_view="\${ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR:-}" __orca_refused="\${${CLAUDE_REFUSED_CONFIG_DIRS_ENV}:-}" __orca_sep=':' __orca_win= __orca_norm= __orca_is_refused=0 __orca_rest= __orca_item= __orca_vn= __orca_pn=
    __orca_claude_plugins=; __orca_claude_plugins_mode=
    case "$__orca_plugin" in [A-Za-z]:*) __orca_sep=';'; __orca_win=1 ;; esac
    case "$__orca_view" in [A-Za-z]:*) __orca_sep=';'; __orca_win=1 ;; esac
    case "$__orca_refused" in [A-Za-z]:*) __orca_win=1 ;; esac
    case "\${OSTYPE:-}" in msys*|cygwin*) __orca_sep=';'; __orca_win=1 ;; esac
    if [ -n "$__orca_refused" ]; then
      local __orca_acct="\${1:-\${HOME:-}/.claude}" __orca_rsep=':' __orca_acct_norm=
      __orca_rest="$__orca_refused"
      if [ -n "$__orca_win" ]; then case "$__orca_refused" in *';'*|[A-Za-z]:*) __orca_rsep=';' ;; esac; fi
      __orca_claude_norm "$__orca_acct"; __orca_acct_norm="$__orca_norm"
      while [ -n "$__orca_rest" ]; do
        case "$__orca_rest" in *"$__orca_rsep"*) __orca_item="\${__orca_rest%%"$__orca_rsep"*}"; __orca_rest="\${__orca_rest#*"$__orca_rsep"}" ;; *) __orca_item="$__orca_rest"; __orca_rest= ;; esac
        [ -n "$__orca_item" ] || continue
        __orca_claude_norm "$__orca_item"
        if [ "$__orca_norm" = "$__orca_acct_norm" ]; then __orca_is_refused=1; break; fi
      done
    fi
    if [ "$__orca_is_refused" = 1 ]; then
      local __orca_kept= __orca_changed=0
      __orca_rest="\${CLAUDE_CODE_PLUGIN_DIRS:-}"
      if [ -n "$__orca_view" ]; then __orca_claude_norm "$__orca_view"; __orca_vn="$__orca_norm"; fi
      if [ -n "$__orca_plugin" ]; then __orca_claude_norm "$__orca_plugin"; __orca_pn="$__orca_norm"; fi
      while [ -n "$__orca_rest" ]; do
        case "$__orca_rest" in *"$__orca_sep"*) __orca_item="\${__orca_rest%%"$__orca_sep"*}"; __orca_rest="\${__orca_rest#*"$__orca_sep"}" ;; *) __orca_item="$__orca_rest"; __orca_rest= ;; esac
        [ -n "$__orca_item" ] || continue
        __orca_claude_norm "$__orca_item"
        if { [ -n "$__orca_vn" ] && [ "$__orca_norm" = "$__orca_vn" ]; } || { [ -n "$__orca_pn" ] && [ "$__orca_norm" = "$__orca_pn" ]; }; then
          __orca_changed=1
        else
          __orca_kept="\${__orca_kept:+$__orca_kept$__orca_sep}$__orca_item"
        fi
      done
      if [ "$__orca_changed" = 1 ]; then
        if [ -n "$__orca_kept" ]; then __orca_claude_plugins_mode=set; __orca_claude_plugins="$__orca_kept"; else __orca_claude_plugins_mode=unset; fi
      fi
      return 0
    fi
    local __orca_cur="\${CLAUDE_CODE_PLUGIN_DIRS:-}" __orca_changed=0
    if [ -n "$__orca_view" ]; then
      local __orca_has_v=0
      case "$__orca_sep$__orca_cur$__orca_sep" in *"$__orca_sep$__orca_view$__orca_sep"*) __orca_has_v=1 ;; esac
      if [ "$__orca_has_v" = 0 ]; then
        __orca_claude_norm "$__orca_view"; __orca_vn="$__orca_norm"; __orca_rest="$__orca_cur"
        while [ -n "$__orca_rest" ]; do
          case "$__orca_rest" in *"$__orca_sep"*) __orca_item="\${__orca_rest%%"$__orca_sep"*}"; __orca_rest="\${__orca_rest#*"$__orca_sep"}" ;; *) __orca_item="$__orca_rest"; __orca_rest= ;; esac
          [ -n "$__orca_item" ] || continue
          __orca_claude_norm "$__orca_item"
          if [ "$__orca_norm" = "$__orca_vn" ]; then __orca_has_v=1; break; fi
        done
      fi
      if [ "$__orca_has_v" = 0 ]; then __orca_cur="\${__orca_cur:+$__orca_cur$__orca_sep}$__orca_view"; __orca_changed=1; fi
    fi
    if [ "$2" = 1 ] && [ -n "$1" ] && [ "$1" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] && [ -n "$__orca_plugin" ]; then
      case "$__orca_sep$__orca_cur$__orca_sep" in *"$__orca_sep$__orca_plugin$__orca_sep"*) ;; *)
        if [ -f "$__orca_plugin/hooks/hooks.json" ] && ! grep -qsE '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' "$1/settings.json"; then
          __orca_cur="\${__orca_cur:+$__orca_cur$__orca_sep}$__orca_plugin"; __orca_changed=1
        fi ;; esac
    fi
    if [ "$__orca_changed" = 1 ]; then __orca_claude_plugins_mode=set; __orca_claude_plugins="$__orca_cur"; fi
  }
  function __orca_claude_apply_plugins {
    if [ "$__orca_claude_plugins_mode" = unset ]; then unset CLAUDE_CODE_PLUGIN_DIRS; elif [ "$__orca_claude_plugins_mode" = set ]; then export CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
  }
  function claude {
    local __orca_claude_home __orca_claude_pointer="\${ORCA_CLAUDE_PROFILE_POINTER:-}" __orca_claude_plugins __orca_claude_plugins_mode
    if [[ "\${${ORCA_IMAGE_PROTOCOL_ENV}:-}" == '${ORCA_IMAGE_PROTOCOL_VALUE}' && -z "\${CLAUDE_CODE_FORCE_TERMINAL_IMAGES+x}" ]]; then
      local -x CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1
    fi
    if [ -z "$__orca_claude_pointer" ]; then
      __orca_claude_plugins_for "\${CLAUDE_CONFIG_DIR:-}" 1
      if [ "$__orca_claude_plugins_mode" = unset ]; then ( unset CLAUDE_CODE_PLUGIN_DIRS; unset -f claude; exec claude "$@" ); return; fi
      if [ "$__orca_claude_plugins_mode" = set ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      command claude "$@"; return
    fi
    # Why: a WSL pane's pointer is relative to the guest home, which the host cannot know at spawn.
    case "$__orca_claude_pointer" in '~/'*) __orca_claude_pointer="\${HOME:-}/\${__orca_claude_pointer#??}" ;; esac
    __orca_claude_home="$(cat "$__orca_claude_pointer" 2>/dev/null || :)"
    if [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ "$CLAUDE_CONFIG_DIR" != "\${ORCA_CLAUDE_INJECTED_CONFIG_DIR:-}" ] &&
      { [ -z "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ] || [ "\${CLAUDE_CONFIG_DIR%/}" != "\${ORCA_CLAUDE_USER_CONFIG_DIR%/}" ]; }; then
      __orca_claude_plugins_for "$CLAUDE_CONFIG_DIR" 1
      if [ "$__orca_claude_plugins_mode" = unset ]; then ( unset CLAUDE_CODE_PLUGIN_DIRS; unset -f claude; exec claude "$@" ); return; fi
      if [ "$__orca_claude_plugins_mode" = set ]; then local -x CLAUDE_CODE_PLUGIN_DIRS="$__orca_claude_plugins"; fi
      command claude "$@"; return
    fi
    # Why exec: bash can keep the subshell leading Claude's foreground group; zsh exec runs functions, hence unset -f.
    # Why: Orca's value replaced the user's own at spawn, so System default restores theirs.
    if [ -z "$__orca_claude_home" ] && [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -n "\${ORCA_CLAUDE_USER_CONFIG_DIR:-}" ]; then
      __orca_claude_plugins_for "$ORCA_CLAUDE_USER_CONFIG_DIR" 1
      ( unset ORCA_CLAUDE_INJECTED_CONFIG_DIR; export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR"; __orca_claude_apply_plugins; unset -f claude; exec claude "$@" ); return
    fi
    if [ -z "$__orca_claude_home" ]; then
      __orca_claude_plugins_for "" 0
      ( unset CLAUDE_CONFIG_DIR ORCA_CLAUDE_INJECTED_CONFIG_DIR; __orca_claude_apply_plugins; unset -f claude; exec claude "$@" ); return
    fi
    case "$__orca_claude_home" in /*|[A-Za-z]:*) ;; *) return 1 ;; esac
    # Why -m 700: matches the folder Orca's setup creates; a credentials folder stays private.
    [ -d "$__orca_claude_home" ] || mkdir -p -m 700 -- "$__orca_claude_home" 2>/dev/null
    __orca_claude_plugins_for "$__orca_claude_home" 0
    ( export CLAUDE_CONFIG_DIR="$__orca_claude_home" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$__orca_claude_home"; __orca_claude_apply_plugins; unset -f claude; exec claude "$@" )
  }
fi
unset __orca_claude_binary
`
}

/** Leading newline separates the preceding codex fragment, which has no trailing newline. */
export function getFishClaudeShellFunction(): string {
  return `
set -l __orca_claude_type (type -t claude 2>/dev/null)
if test "$__orca_claude_type" = file; and begin; test -n "$ORCA_CLAUDE_PROFILE_POINTER"; or test -n "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"; or test -n "$${CLAUDE_REFUSED_CONFIG_DIRS_ENV}"; or test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; end
  function __orca_claude_norm
    set -l p "$argv[1]"
    test "$argv[2]" = 1; and set p (string replace -a '\\\\' '/' -- "$p")
    string replace -r '(?<=.)/+$' '' -- "$p"
  end
  # Why: strip only Orca's plugin dirs when the resolved account refuses sideloaded plugins; otherwise ensure Orca's dirs are present.
  function __orca_claude_plugins_for
    set -l plugin "$${CLAUDE_HOOK_PLUGIN_DIR_ENV}"; set -l view "$ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR"; set -l refused "$${CLAUDE_REFUSED_CONFIG_DIRS_ENV}"
    set -l sep ':'; set -l win 0; if string match -qr '^[A-Za-z]:' -- "$plugin"; or string match -qr '^[A-Za-z]:' -- "$view"; set sep ';'; set win 1; end
    set -l is_refused 0
    if test -n "$refused"
      set -l acct "$argv[1]"; test -z "$acct"; and set acct "$HOME/.claude"
      set -l acct_norm (__orca_claude_norm "$acct" $win)
      set -l rsep ':'; if test "$win" = 1; and string match -qr '(;|^[A-Za-z]:)' -- "$refused"; set rsep ';'; end
      for item in (string split -- $rsep "$refused")
        test -n "$item"; and test (__orca_claude_norm "$item" $win) = "$acct_norm"; and begin; set is_refused 1; break; end
      end
    end
    if test "$is_refused" = 1
      set -l vn ""; test -n "$view"; and set vn (__orca_claude_norm "$view" $win)
      set -l pn ""; test -n "$plugin"; and set pn (__orca_claude_norm "$plugin" $win)
      set -l kept; set -l changed 0
      for item in (string split -- $sep "$CLAUDE_CODE_PLUGIN_DIRS")
        test -n "$item"; or continue
        set -l n (__orca_claude_norm "$item" $win)
        if begin; test -n "$vn"; and test "$n" = "$vn"; end; or begin; test -n "$pn"; and test "$n" = "$pn"; end
          set changed 1
        else
          set -a kept "$item"
        end
      end
      test "$changed" = 1; and begin; test (count $kept) -gt 0; and echo "SET:"(string join -- $sep $kept); or echo UNSET; end
      return 0
    end
    set -l cur "$CLAUDE_CODE_PLUGIN_DIRS"; set -l changed 0
    if test -n "$view"; and not contains -- "$view" (string split -- $sep "$cur")
      set -l vn (__orca_claude_norm "$view" $win); set -l has_v 0
      for item in (string split -- $sep "$cur")
        test -n "$item"; and test (__orca_claude_norm "$item" $win) = "$vn"; and begin; set has_v 1; break; end
      end
      if test "$has_v" = 0
        set cur (test -n "$cur"; and echo "$cur$sep$view"; or echo "$view"); set changed 1
      end
    end
    if test "$argv[2]" = 1; and test -n "$argv[1]"; and test "$argv[1]" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and test -n "$plugin"; and not contains -- "$plugin" (string split -- $sep "$cur"); and test -f "$plugin/hooks/hooks.json"
      if not begin; test -f "$argv[1]/settings.json"; and string match -qr -- '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' < "$argv[1]/settings.json"; end
        set cur (test -n "$cur"; and echo "$cur$sep$plugin"; or echo "$plugin"); set changed 1
      end
    end
    test "$changed" = 1; and echo "SET:$cur"
  end
  function claude
    test "$${ORCA_IMAGE_PROTOCOL_ENV}" = '${ORCA_IMAGE_PROTOCOL_VALUE}'; and not set -q CLAUDE_CODE_FORCE_TERMINAL_IMAGES; and set -lx CLAUDE_CODE_FORCE_TERMINAL_IMAGES 1
    if test -z "$ORCA_CLAUDE_PROFILE_POINTER"
      set -l p (__orca_claude_plugins_for "$CLAUDE_CONFIG_DIR" 1)
      test "$p" = UNSET; and begin; command env -u CLAUDE_CODE_PLUGIN_DIRS claude $argv; return $status; end
      string match -q 'SET:*' -- "$p"; and set -lx CLAUDE_CODE_PLUGIN_DIRS (string sub -s 5 -- "$p")
      command claude $argv; return $status
    end
    # Why: a WSL pane's pointer is relative to the guest home, which the host cannot know at spawn.
    set -l pointer (string replace -r '^~/' "$HOME/" -- "$ORCA_CLAUDE_PROFILE_POINTER")
    set -l profile (cat "$pointer" 2>/dev/null)
    set -l own (string trim -r -c / -- "$ORCA_CLAUDE_USER_CONFIG_DIR")
    set -l current (string trim -r -c / -- "$CLAUDE_CONFIG_DIR")
    if test -n "$CLAUDE_CONFIG_DIR"; and test "$CLAUDE_CONFIG_DIR" != "$ORCA_CLAUDE_INJECTED_CONFIG_DIR"; and begin; test -z "$own"; or test "$current" != "$own"; end
      set -l p (__orca_claude_plugins_for "$CLAUDE_CONFIG_DIR" 1)
      test "$p" = UNSET; and begin; command env -u CLAUDE_CODE_PLUGIN_DIRS claude $argv; return $status; end
      string match -q 'SET:*' -- "$p"; and set -lx CLAUDE_CODE_PLUGIN_DIRS (string sub -s 5 -- "$p")
      command claude $argv; return $status
    end
    # Why command env: a user env function (e.g. grc's) pipes stdout, so Claude would start in --print mode.
    if test -z "$profile"; and test -n "$CLAUDE_CONFIG_DIR"; and test -n "$ORCA_CLAUDE_USER_CONFIG_DIR"
      set -l p (__orca_claude_plugins_for "$ORCA_CLAUDE_USER_CONFIG_DIR" 1)
      test "$p" = UNSET; and begin; command env -u ORCA_CLAUDE_INJECTED_CONFIG_DIR -u CLAUDE_CODE_PLUGIN_DIRS CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" claude $argv; return $status; end
      string match -q 'SET:*' -- "$p"; and set -lx CLAUDE_CODE_PLUGIN_DIRS (string sub -s 5 -- "$p")
      command env -u ORCA_CLAUDE_INJECTED_CONFIG_DIR CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" claude $argv; return $status
    end
    if test -z "$profile"
      set -l p (__orca_claude_plugins_for "" 0)
      test "$p" = UNSET; and begin; command env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR -u CLAUDE_CODE_PLUGIN_DIRS claude $argv; return $status; end
      string match -q 'SET:*' -- "$p"; and set -lx CLAUDE_CODE_PLUGIN_DIRS (string sub -s 5 -- "$p")
      command env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR claude $argv; return $status
    end
    if not string match -qr '^(/|[A-Za-z]:)' -- "$profile"; return 1; end
    test -d "$profile"; or mkdir -p -m 700 -- "$profile" 2>/dev/null
    set -l p (__orca_claude_plugins_for "$profile" 0)
    test "$p" = UNSET; and begin; command env -u CLAUDE_CODE_PLUGIN_DIRS CLAUDE_CONFIG_DIR="$profile" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$profile" claude $argv; return $status; end
    string match -q 'SET:*' -- "$p"; and set -lx CLAUDE_CODE_PLUGIN_DIRS (string sub -s 5 -- "$p")
    command env CLAUDE_CONFIG_DIR="$profile" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$profile" claude $argv
  end
end
set -e __orca_claude_type
`
}

export function getPowerShellClaudeShellFunction(): string {
  return `$orcaClaudeCommand = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1
if (($env:ORCA_CLAUDE_PROFILE_POINTER -or $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV} -or $env:${CLAUDE_REFUSED_CONFIG_DIRS_ENV} -or $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}') -and $orcaClaudeCommand -and
    $orcaClaudeCommand.CommandType -in @("Application", "ExternalScript")) {
function Global:claude {
    $names = @('CLAUDE_CONFIG_DIR', 'ORCA_CLAUDE_INJECTED_CONFIG_DIR', 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES', 'CLAUDE_CODE_PLUGIN_DIRS')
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
        $p = $env:${CLAUDE_HOOK_PLUGIN_DIR_ENV}; $v = $env:ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR; $r = $env:${CLAUDE_REFUSED_CONFIG_DIRS_ENV}
        $c = $env:CLAUDE_CONFIG_DIR; $s = [IO.Path]::PathSeparator; $d = @("$env:CLAUDE_CODE_PLUGIN_DIRS".Split($s)|?{$_})
        $n = { "$args".Replace('\\','/').TrimEnd('/') }; $a = if ($c) { $c } else { "$HOME/.claude" }
        if ($r -and ($r.Split($s)|%{& $n $_}) -contains (& $n $a)) {
            $o = @($p,$v|?{$_}|%{& $n $_}); $k = @($d|?{$o -notcontains (& $n $_)})
            if ($k) { $env:CLAUDE_CODE_PLUGIN_DIRS = $k -join $s } else { ri Env:CLAUDE_CODE_PLUGIN_DIRS -ea 0 }
        } else {
            if ($v -and $d -notcontains $v -and ($d|%{& $n $_}) -notcontains (& $n $v)) { $d += $v; $env:CLAUDE_CODE_PLUGIN_DIRS = $d -join $s }
            if ($p -and $c -and $c -ne $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR -and $d -notcontains $p -and
                (Test-Path -LiteralPath "$p/hooks/hooks.json" -PathType Leaf) -and
                -not (Select-String -Quiet -Pattern '${CLAUDE_MANAGED_HOOK_COMMAND_PATTERN}' -LiteralPath "$c/settings.json" -ea 0)) {
                $env:CLAUDE_CODE_PLUGIN_DIRS = ($d + $p) -join $s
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
            if ($null -eq $saved[$name]) { Remove-Item -LiteralPath "Env:$name" -ea 0 }
            else { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
        }
    }
}
}
Remove-Variable orcaClaudeCommand -ea 0
`
}
