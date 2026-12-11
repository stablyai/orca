export const MANAGED_DATA_ACCOUNT_POSIX_RESTORE = `if [[ -n "\${ORCA_DATA_ACCOUNT_DATA_HOME:-}" ]]; then
  # Only providers that supply XDG overrides carry the state-home marker.
  if [[ -n "\${ORCA_DATA_ACCOUNT_STATE_HOME:-}" ]]; then
    export XDG_DATA_HOME="\${ORCA_DATA_ACCOUNT_DATA_HOME}"
    export XDG_STATE_HOME="\${ORCA_DATA_ACCOUNT_STATE_HOME}"
  fi
  if [[ "\${ORCA_DATA_ACCOUNT_PROVIDER:-}" == opencode ]]; then
    export OPENCODE_AUTH_CONTENT=""
    export OPENCODE_DB="opencode.db"
  fi
  if [[ "\${ORCA_DATA_ACCOUNT_PROVIDER:-}" == mistral-vibe ]]; then
    export VIBE_HOME="\${ORCA_DATA_ACCOUNT_DATA_HOME}"
  fi
fi`

export const MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE = `if ($env:ORCA_DATA_ACCOUNT_DATA_HOME) {
  if ($env:ORCA_DATA_ACCOUNT_STATE_HOME) {
    $env:XDG_DATA_HOME = $env:ORCA_DATA_ACCOUNT_DATA_HOME
    $env:XDG_STATE_HOME = $env:ORCA_DATA_ACCOUNT_STATE_HOME
  }
  if ($env:ORCA_DATA_ACCOUNT_PROVIDER -eq 'opencode') {
    $env:OPENCODE_AUTH_CONTENT = ''
    $env:OPENCODE_DB = 'opencode.db'
  }
  if ($env:ORCA_DATA_ACCOUNT_PROVIDER -eq 'mistral-vibe') {
    $env:VIBE_HOME = $env:ORCA_DATA_ACCOUNT_DATA_HOME
  }
}`

export const MANAGED_DATA_ACCOUNT_FISH_RESTORE = `        if set -q ORCA_DATA_ACCOUNT_DATA_HOME; and test -n "$ORCA_DATA_ACCOUNT_DATA_HOME"
            if set -q ORCA_DATA_ACCOUNT_STATE_HOME; and test -n "$ORCA_DATA_ACCOUNT_STATE_HOME"
                set -gx XDG_DATA_HOME "$ORCA_DATA_ACCOUNT_DATA_HOME"
                set -gx XDG_STATE_HOME "$ORCA_DATA_ACCOUNT_STATE_HOME"
            end
            if test "$ORCA_DATA_ACCOUNT_PROVIDER" = opencode
                set -gx OPENCODE_AUTH_CONTENT ''
                set -gx OPENCODE_DB opencode.db
            end
            if test "$ORCA_DATA_ACCOUNT_PROVIDER" = mistral-vibe
                set -gx VIBE_HOME "$ORCA_DATA_ACCOUNT_DATA_HOME"
            end
        end`
