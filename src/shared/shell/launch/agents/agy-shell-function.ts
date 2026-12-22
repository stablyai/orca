import { getCurrentLocalPlatform } from '../../../execution-host/execution-host'

// Selection and the legacy credential writers must cut over together.
export function agyProfileRoutingEnabled(): boolean {
  return getCurrentLocalPlatform() !== 'win32'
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
    $exe = $env:ORCA_AGY_LAUNCHER
    if ($exe) {
      $argv = @('__agy-profile') + @(__OrcaEscapeNativeArgs $exe $args)
    } else {
      if ($args[0] -ne 'default' -and ($args[0] -ne 'current' -or $env:ORCA_AGY_UNAVAILABLE)) { throw 'Managed agy requires a native Orca launcher.' }
      $exe = Get-Command agy -All -CommandType Application -ErrorAction Stop |
        Where-Object { $_.Extension -in '.exe', '.com' } | Select-Object -First 1 -ExpandProperty Source
      if (-not $exe) { throw 'A native agy executable is required.' }
      $argv = @(__OrcaEscapeNativeArgs $exe @($args | Select-Object -Skip 1))
    }
    if ($MyInvocation.ExpectingInput) { $input | & $exe @argv }
    else { & $exe @argv }
    $global:LASTEXITCODE = $LASTEXITCODE
}
}
`
