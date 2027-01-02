export const MANAGED_DATA_ACCOUNT_POSIX_RESTORE = `if [[ -n "\${ORCA_DATA_ACCOUNT_DATA_HOME:-}" ]]; then
  if [[ "\${ORCA_DATA_ACCOUNT_PROVIDER:-}" == mistral-vibe ]]; then
    export VIBE_HOME="\${ORCA_DATA_ACCOUNT_DATA_HOME}"
    export VIBE_TOKEN_STORE=file
    export VIBE_TEST_DISABLE_KEYRING=1
    export MISTRAL_API_KEY=""
  else
    export XDG_DATA_HOME="\${ORCA_DATA_ACCOUNT_DATA_HOME}"
    export XDG_STATE_HOME="\${ORCA_DATA_ACCOUNT_STATE_HOME}"
    if [[ "\${ORCA_DATA_ACCOUNT_PROVIDER:-}" == opencode ]]; then
      export OPENCODE_AUTH_CONTENT=""
      export OPENCODE_DB="opencode.db"
    elif [[ "\${ORCA_DATA_ACCOUNT_PROVIDER:-}" == muse ]]; then
      if [[ -n "\${ORCA_DATA_ACCOUNT_CONFIG_HOME:-}" ]]; then
        export XDG_CONFIG_HOME="\${ORCA_DATA_ACCOUNT_CONFIG_HOME}"
      fi
      export TBH_CREDENTIAL_BACKEND="file"
      export META_API_KEY=""
    fi
  fi
fi`

export const MANAGED_DATA_ACCOUNT_POWERSHELL_RESTORE = `&{if($d=$env:ORCA_DATA_ACCOUNT_DATA_HOME){if($env:ORCA_DATA_ACCOUNT_PROVIDER -eq 'mistral-vibe'){$env:VIBE_HOME=$d;$env:VIBE_TOKEN_STORE='file';$env:VIBE_TEST_DISABLE_KEYRING='1';$env:MISTRAL_API_KEY=''}else{$env:XDG_DATA_HOME=$d;$env:XDG_STATE_HOME=$env:ORCA_DATA_ACCOUNT_STATE_HOME;if($c=$env:ORCA_DATA_ACCOUNT_CONFIG_HOME){$env:XDG_CONFIG_HOME=$c}switch($env:ORCA_DATA_ACCOUNT_PROVIDER){opencode{$env:OPENCODE_AUTH_CONTENT='';$env:OPENCODE_DB='opencode.db'}muse{$env:TBH_CREDENTIAL_BACKEND='file';$env:META_API_KEY=''}}}}}`

export const MANAGED_DATA_ACCOUNT_FISH_RESTORE = `        if set -q ORCA_DATA_ACCOUNT_DATA_HOME; and test -n "$ORCA_DATA_ACCOUNT_DATA_HOME"
            if test "$ORCA_DATA_ACCOUNT_PROVIDER" = mistral-vibe
                set -gx VIBE_HOME "$ORCA_DATA_ACCOUNT_DATA_HOME"
                set -gx VIBE_TOKEN_STORE file
                set -gx VIBE_TEST_DISABLE_KEYRING 1
                set -gx MISTRAL_API_KEY ''
            else
                set -gx XDG_DATA_HOME "$ORCA_DATA_ACCOUNT_DATA_HOME"
                set -gx XDG_STATE_HOME "$ORCA_DATA_ACCOUNT_STATE_HOME"
                if test "$ORCA_DATA_ACCOUNT_PROVIDER" = opencode
                    set -gx OPENCODE_AUTH_CONTENT ''
                    set -gx OPENCODE_DB opencode.db
                else if test "$ORCA_DATA_ACCOUNT_PROVIDER" = muse
                    if set -q ORCA_DATA_ACCOUNT_CONFIG_HOME; and test -n "$ORCA_DATA_ACCOUNT_CONFIG_HOME"
                        set -gx XDG_CONFIG_HOME "$ORCA_DATA_ACCOUNT_CONFIG_HOME"
                    end
                    set -gx TBH_CREDENTIAL_BACKEND file
                    set -gx META_API_KEY ''
                end
            end
        end`
