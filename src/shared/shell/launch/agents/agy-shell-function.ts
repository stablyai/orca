export const POSIX_AGY_FUNCTION = `if [ -n "\${ORCA_AGY_LAUNCHER:-}" ] && ! typeset -f agy >/dev/null 2>&1 && ! alias agy >/dev/null 2>&1; then
  function agy { "$ORCA_AGY_LAUNCHER" __agy-profile current "$@"; }
fi
`

export const FISH_AGY_FUNCTION = `
if test -n "$ORCA_AGY_LAUNCHER"; and not functions -q agy; and not abbr -q agy
  function agy
    command "$ORCA_AGY_LAUNCHER" __agy-profile current $argv
  end
end
`

export const POWERSHELL_AGY_FUNCTION = `if ($env:ORCA_AGY_LAUNCHER -and (Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1).CommandType -eq 'Application') {
  function Global:agy {
    $argv = @(__OrcaEscapeNativeArgs $env:ORCA_AGY_LAUNCHER $args)
    if ($MyInvocation.ExpectingInput) { $input | & $env:ORCA_AGY_LAUNCHER __agy-profile current @argv }
    else { & $env:ORCA_AGY_LAUNCHER __agy-profile current @argv }
    $global:LASTEXITCODE = $LASTEXITCODE
  }
}
`

export function stripAgyHostEnvironment(env: NodeJS.ProcessEnv) {
  const keys = Object.keys(env)
  // A guest's own launch settings stay intact when no desktop account was injected.
  if (
    !keys.some(
      (key) =>
        /^ORCA_AGY_/i.test(key) ||
        (/^GEMINI_HOME$/i.test(key) && /[\\/]antigravity-profiles[\\/]/i.test(env[key] ?? ''))
    )
  ) {
    return
  }
  for (const key of keys) {
    if (
      /^(?:ORCA_AGY_.*|AGY_.*|GEMINI_HOME|GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_APPLICATION_CREDENTIALS)$/i.test(
        key
      )
    ) {
      delete env[key]
    }
  }
}
