/**
 * glibc keeps what V8 frees (a compiled bundle, every ended worker) stranded in its arenas; serving
 * allocations of 16 KB and up from mmap returns it. glibc reads GLIBC_TUNABLES only at exec, so the
 * launch sets it and each host process removes it at once: shells, agents and git must keep the
 * user's malloc.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const HOST_MALLOC_TUNABLES = 'glibc.malloc.mmap_threshold=16384'
export const GLIBC_TUNABLES_ENV = 'GLIBC_TUNABLES'
/** Says the launch, not the user, set GLIBC_TUNABLES; nothing else may be removed. */
export const HOST_MALLOC_TUNABLES_ENV = 'ORCA_HOST_MALLOC_TUNABLES'

let claimed: string | null = null

/** A GLIBC_TUNABLES the user already set (e.g. via WSLENV) wins; the claim then leaves it alone. */
export function hostMallocTunablesLaunchEnv(): [
  name: string,
  value: string,
  mode?: 'keep-existing'
][] {
  return [
    [GLIBC_TUNABLES_ENV, HOST_MALLOC_TUNABLES, 'keep-existing'],
    [HOST_MALLOC_TUNABLES_ENV, HOST_MALLOC_TUNABLES]
  ]
}

export function rememberDaemonMallocTunables(value: string): void {
  claimed = value
}

/**
 * For a POSIX launch of the slot at `$orcad_sd`. Only one whose daemon bundle claims the marker gets
 * it; an older one would leak it to user shells.
 */
export const EXPORT_HOST_MALLOC_TUNABLES_SH =
  `{ [ -n "\${${GLIBC_TUNABLES_ENV}+set}" ] || ! grep -qF ${HOST_MALLOC_TUNABLES_ENV} "$orcad_sd/daemon-entry.js" 2>/dev/null || ` +
  `export ${GLIBC_TUNABLES_ENV}=${HOST_MALLOC_TUNABLES} ${HOST_MALLOC_TUNABLES_ENV}=${HOST_MALLOC_TUNABLES}; }`

/** As above, for a server spawned directly from `slotDir`. */
export function hostMallocTunablesSpawnEnv(
  env: NodeJS.ProcessEnv,
  slotDir: string,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return platform !== 'linux' ||
    env[GLIBC_TUNABLES_ENV] !== undefined ||
    !slotClaimsMallocTunables(slotDir)
    ? {}
    : {
        [GLIBC_TUNABLES_ENV]: HOST_MALLOC_TUNABLES,
        [HOST_MALLOC_TUNABLES_ENV]: HOST_MALLOC_TUNABLES
      }
}

function slotClaimsMallocTunables(slotDir: string): boolean {
  try {
    return readFileSync(join(slotDir, 'daemon-entry.js')).includes(HOST_MALLOC_TUNABLES_ENV)
  } catch {
    return false
  }
}

/** Only the daemon, another host process, inherits what this one claimed. */
export function hostMallocTunablesDaemonEnv(): Record<string, string> {
  return claimed === null
    ? {}
    : { [GLIBC_TUNABLES_ENV]: claimed, [HOST_MALLOC_TUNABLES_ENV]: claimed }
}
