// Selection and the legacy credential writers must cut over together.
export function agyProfileRoutingEnabled(): boolean {
  return false
}

export const POSIX_AGY_FUNCTION = `if { [ -n "\${ORCA_AGY_LAUNCHER:-}" ] || [ -n "\${ORCA_AGY_UNAVAILABLE:-}" ]; } && ! typeset -f agy >/dev/null 2>&1 && ! alias agy >/dev/null 2>&1; then
  function agy {
    if [ -z "\${ORCA_AGY_LAUNCHER:-}" ]; then
      echo 'Managed agy requires a native Orca launcher.' >&2
      return 1
    fi
    "$ORCA_AGY_LAUNCHER" __agy-profile current "$@"
  }
fi
`

export const FISH_AGY_FUNCTION = `
if test -n "$ORCA_AGY_LAUNCHER" -o -n "$ORCA_AGY_UNAVAILABLE"; and not functions -q agy; and not abbr -q agy
  function agy
    if test -z "$ORCA_AGY_LAUNCHER"
      echo 'Managed agy requires a native Orca launcher.' >&2
      return 1
    end
    command "$ORCA_AGY_LAUNCHER" __agy-profile current $argv
  end
end
`

export const POWERSHELL_AGY_FUNCTION = `if ($env:ORCA_AGY_USER_DATA -or $env:ORCA_AGY_LAUNCHER -or $env:ORCA_AGY_UNAVAILABLE) {
if ((Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1).CommandType -eq 'Application') {
  function Global:agy {
    if ($MyInvocation.ExpectingInput) { $input | __OrcaRunAgy current @args }
    else { __OrcaRunAgy current @args }
  }
}
function Global:__OrcaRunAgy {
    if (-not $env:ORCA_AGY_LAUNCHER) {
      if ($args[0] -ne 'default' -and ($args[0] -ne 'current' -or $env:ORCA_AGY_UNAVAILABLE)) { throw 'Managed agy requires a native Orca launcher.' }
      $binary = (Get-Command agy -All -CommandType Application -ErrorAction Stop |
        Where-Object { $_.Extension -in '.exe', '.com' } | Select-Object -First 1 -ExpandProperty Source)
      if (-not $binary) { throw 'A native agy executable is required.' }
      $argv = @(__OrcaEscapeNativeArgs $binary @($args | Select-Object -Skip 1))
      if ($MyInvocation.ExpectingInput) { $input | & $binary @argv }
      else { & $binary @argv }
      $global:LASTEXITCODE = $LASTEXITCODE
      return
    }
    $argv = @(__OrcaEscapeNativeArgs $env:ORCA_AGY_LAUNCHER $args)
    if ($MyInvocation.ExpectingInput) { $input | & $env:ORCA_AGY_LAUNCHER __agy-profile @argv }
    else { & $env:ORCA_AGY_LAUNCHER __agy-profile @argv }
    $global:LASTEXITCODE = $LASTEXITCODE
}
}
`

const desktopAgyKey =
  /^(?:ORCA_AGY_.*|AGY_TOKEN|AGY_CLI_TOKEN_SEEDED|AGY_ADC_AUTH|AGY_ACCOUNT|AGY_LLM_GATEWAY_.*|AGY_CLI_FORCE_FILE_TOKEN_STORAGE|AGY_UNIFIED_LOGIN|GEMINI_(?:HOME|DIR|API_KEY)|ANTIGRAVITY_(?:GEMINI_DIR|APP_DATA_DIR|CONFIG_REL_DIR)|JETSKI_(?:APP_DATA_DIR|OAUTH_TOKEN)|GOOGLE_(?:API_KEY|OAUTH_ACCESS_TOKEN|APPLICATION_CREDENTIALS))$/i

export function stripAgyHostEnvironment(env: NodeJS.ProcessEnv, guest?: NodeJS.ProcessEnv) {
  for (const key of Object.keys(env)) {
    if (desktopAgyKey.test(key)) {
      delete env[key]
    } else if (key.toUpperCase() === 'WSLENV' && env[key]) {
      env[key] = env[key]
        .split(':')
        .filter((entry) => !desktopAgyKey.test(entry.split('/')[0]))
        .join(':')
    }
  }
  const restored: string[] = []
  for (const [key, value] of Object.entries(guest ?? {})) {
    if (value !== undefined && desktopAgyKey.test(key) && !/^ORCA_AGY_/i.test(key)) {
      env[key] = value
      restored.push(key)
    }
  }
  return restored
}
