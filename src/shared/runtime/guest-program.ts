/** The Bun program that runs Orca's helpers on a WSL distro or SSH host, which may have no Node. */
export const GUEST_HELPERS_PROGRAM = 'orca-guest-helpers'
export const GUEST_HELPERS_TARGET = 'linux-x64-glibc'
export const GUEST_HELPERS_ASSET = `${GUEST_HELPERS_PROGRAM}-${GUEST_HELPERS_TARGET}`

/** Helpers the program contains; each runs in place of its Node bundle. */
export const GUEST_HELPER_NAMES = ['hook-relay', 'browser-relay'] as const
export type GuestHelperName = (typeof GUEST_HELPER_NAMES)[number]

/** What `--identity` prints, so a host never runs another version's or platform's program. */
export function guestHelpersIdentity(appVersion: string): string {
  return `${appVersion} ${GUEST_HELPERS_TARGET}`
}
