export const WSL_POLYTOKEN_KEYS = ['POLYTOKEN_CONFIG_PATH', 'XDG_CONFIG_HOME'] as const

// Keep explicit empties distinct from missing values, and let Fish find its usual config.fish.
export const WSL_POLYTOKEN_CAPTURE = `_orca_save_polytoken_profile() {
${WSL_POLYTOKEN_KEYS.map(
  (key) => `  case ":\${ORCA_WSL_POLYTOKEN_KEYS:-}:" in
    *:${key}:*)
      export ORCA_WSL_${key}_VALUE="\${${key}-}"
      if [ "\${1-}" != keep ]; then unset ${key}; fi
      ;;
  esac`
).join('\n')}
  unset ORCA_WSL_POLYTOKEN_KEYS
}`

export const WSL_POLYTOKEN_POSIX_RESTORE = WSL_POLYTOKEN_KEYS.map(
  (key) => `if [ -n "\${ORCA_WSL_${key}_VALUE+x}" ]; then
  export ${key}="$ORCA_WSL_${key}_VALUE"
  unset ORCA_WSL_${key}_VALUE
fi`
).join('\n')

export const WSL_POLYTOKEN_FISH_RESTORE = WSL_POLYTOKEN_KEYS.map(
  (key) => `if set -q ORCA_WSL_${key}_VALUE
    set -gx ${key} "$ORCA_WSL_${key}_VALUE"
    set -e ORCA_WSL_${key}_VALUE
end`
).join('\n')
