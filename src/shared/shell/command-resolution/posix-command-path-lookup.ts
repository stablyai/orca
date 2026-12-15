import { quotePosixShell } from '../launch/shell-argument-quoting'

export type PosixCommandPathLookupTarget =
  | { kind: 'literal'; value: string }
  | { kind: 'shell-variable'; name: string }

const SHELL_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export type PosixCommandPathLookupOptions = {
  /** Skip Windows-mounted PATH entries during WSL search, not after the first hit: otherwise a Windows CLI masks a later guest CLI.
   * Use mount metadata, not /mnt spelling, because automount roots vary and ordinary Linux may use /mnt. */
  skipWindowsMountDirs?: boolean
  /** Test seam: the mount table read for `skipWindowsMountDirs`. */
  mountTable?: string
}

export function buildPosixCommandPathLookupScript(
  target: PosixCommandPathLookupTarget,
  options: PosixCommandPathLookupOptions = {}
): string {
  const commandAssignment = buildCommandAssignment(target)
  // Recognize drvfs/9p/virtiofs independent of mount root. Cache the table once per shell with ${x+set}, including empty results:
  // callers loop over every agent, and one awk fork each previously spent 36 probes’ 10s budget.
  // Builtins only: minimal distros ship no awk (#65477).
  const mountPrelude = options.skipWindowsMountDirs
    ? [
<<<<<<< HEAD
        '[ "${_topo_win_mounts+set}" = set ] || _topo_win_mounts=$(awk \'$3 == "drvfs" || $3 == "9p" || $3 == "virtiofs" { print $2 }\' /proc/mounts 2>/dev/null)'
=======
        `[ "\${_orca_win_mounts+set}" = set ] || { _orca_win_mounts=; while read -r _orca_mount_source _orca_mount_dir _orca_mount_type _orca_mount_rest; do case "$_orca_mount_type" in drvfs | 9p | virtiofs) _orca_win_mounts="$_orca_win_mounts $_orca_mount_dir" ;; esac; done < ${quotePosixShell(options.mountTable ?? '/proc/mounts')}; } 2>/dev/null || :`
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
      ]
    : []
  const skipMountComponent = options.skipWindowsMountDirs
    ? [
        '      for _topo_win_mount in $_topo_win_mounts; do',
        '        case "$_topo_lookup_component/" in',
        '          "$_topo_win_mount"/*) _topo_lookup_component= ;;',
        '        esac',
        '      done',
        '      if [ -z "$_topo_lookup_component" ]; then',
        '        [ -n "$_topo_lookup_has_more" ] || break',
        '        continue',
        '      fi'
      ]
    : []
  // Shell command resolution can be masked by aliases, functions, and builtins, so inspect PATH.
  return [
    `_topo_lookup_command=${commandAssignment}`,
    'resolved=',
    ...mountPrelude,
    'case "$_topo_lookup_command" in',
    '  */*)',
    '    case "$_topo_lookup_command" in',
    '      /*) _topo_lookup_candidate=$_topo_lookup_command ;;',
    '      *) _topo_lookup_candidate=${PWD%/}/$_topo_lookup_command ;;',
    '    esac',
    '    if [ -x "$_topo_lookup_candidate" ] && [ ! -d "$_topo_lookup_candidate" ]; then',
    '      resolved=$_topo_lookup_candidate',
    '    fi',
    '    ;;',
    '  *)',
    '    _topo_lookup_remaining=${PATH-}',
    '    while :; do',
    '      case "$_topo_lookup_remaining" in',
    '        *:*)',
    '          _topo_lookup_component=${_topo_lookup_remaining%%:*}',
    '          _topo_lookup_remaining=${_topo_lookup_remaining#*:}',
    '          _topo_lookup_has_more=1',
    '          ;;',
    '        *)',
    '          _topo_lookup_component=$_topo_lookup_remaining',
    '          _topo_lookup_has_more=',
    '          ;;',
    '      esac',
    ...skipMountComponent,
    '      [ -n "$_topo_lookup_component" ] || _topo_lookup_component=.',
    '      case "$_topo_lookup_component" in',
    '        /*) _topo_lookup_candidate=$_topo_lookup_component/$_topo_lookup_command ;;',
    '        *) _topo_lookup_candidate=${PWD%/}/$_topo_lookup_component/$_topo_lookup_command ;;',
    '      esac',
    '      if [ -x "$_topo_lookup_candidate" ] && [ ! -d "$_topo_lookup_candidate" ]; then',
    '        resolved=$_topo_lookup_candidate',
    '        break',
    '      fi',
    '      [ -n "$_topo_lookup_has_more" ] || break',
    '    done',
    '    ;;',
    'esac'
  ].join('\n')
}

function buildCommandAssignment(target: PosixCommandPathLookupTarget): string {
  if (target.kind === 'literal') {
    return quotePosixShell(target.value)
  }
  if (!SHELL_VARIABLE_NAME_PATTERN.test(target.name)) {
    throw new Error(`Invalid shell variable name: ${target.name}`)
  }
  return `\${${target.name}-}`
}
