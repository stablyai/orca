// Login profiles can rebuild PATH; re-add Orca's CLI first and Orca's own agent copies last.
export const ORCA_CLI_POSIX_PATH_RESTORE = `if [ -n "\${ORCA_CLI_BIN_DIR:-}" ]; then
  case "\${PATH:-}" in
    "$ORCA_CLI_BIN_DIR"|"$ORCA_CLI_BIN_DIR":*) ;;
    *) export PATH="$ORCA_CLI_BIN_DIR\${PATH:+:$PATH}" ;;
  esac
fi
if [ -n "\${ORCA_MANAGED_AGENT_PATH:-}" ]; then
  case ":\${PATH:-}:" in
    *":$ORCA_MANAGED_AGENT_PATH:"*) ;;
    *) export PATH="\${PATH:+$PATH:}$ORCA_MANAGED_AGENT_PATH" ;;
  esac
fi
if [ -n "\${ORCA_HEAVY_COMMAND_BIN:-}" ]; then
  case "\${PATH:-}" in
    "$ORCA_HEAVY_COMMAND_BIN"|"$ORCA_HEAVY_COMMAND_BIN":*) ;;
    *) export PATH="$ORCA_HEAVY_COMMAND_BIN\${PATH:+:$PATH}" ;;
  esac
fi`

// Fish equivalent of ORCA_CLI_POSIX_PATH_RESTORE; never uses bare fish_add_path (which mutates universal $fish_user_paths).
export const ORCA_CLI_FISH_PATH_RESTORE = `if set -q ORCA_CLI_BIN_DIR; and test -n "$ORCA_CLI_BIN_DIR"
  if not set -q PATH[1]; or test "x$PATH[1]" != "x$ORCA_CLI_BIN_DIR"
    set -l _orca_path_rest
    for _orca_path_entry in $PATH
      if test "x$_orca_path_entry" != "x$ORCA_CLI_BIN_DIR"
        set -a _orca_path_rest "$_orca_path_entry"
      end
    end
    set -gx PATH "$ORCA_CLI_BIN_DIR" $_orca_path_rest
  end
end
if set -q ORCA_MANAGED_AGENT_PATH
  for _orca_agent_dir in $ORCA_MANAGED_AGENT_PATH
    if test -n "$_orca_agent_dir"; and not contains -- "$_orca_agent_dir" $PATH
      set -gx PATH $PATH "$_orca_agent_dir"
    end
  end
end
if set -q ORCA_HEAVY_COMMAND_BIN; and test -n "$ORCA_HEAVY_COMMAND_BIN"
  if not set -q PATH[1]; or test "x$PATH[1]" != "x$ORCA_HEAVY_COMMAND_BIN"
    set -l _orca_heavy_rest
    for _orca_path_entry in $PATH
      if test "x$_orca_path_entry" != "x$ORCA_HEAVY_COMMAND_BIN"
        set -a _orca_heavy_rest "$_orca_path_entry"
      end
    end
    set -gx PATH "$ORCA_HEAVY_COMMAND_BIN" $_orca_heavy_rest
  end
end`
