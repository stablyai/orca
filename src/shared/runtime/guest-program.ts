/** The Bun program that runs Orca's helpers on a WSL distro or SSH host, which may have no Node. */
export const GUEST_HELPERS_PROGRAM = 'orca-guest-helpers'
export const GUEST_HELPERS_TARGET = 'linux-x64-glibc'
export const GUEST_HELPERS_ASSET = `${GUEST_HELPERS_PROGRAM}-${GUEST_HELPERS_TARGET}`

/** Long-lived relays: they say when they are ready, and can be started again at any time. */
export const GUEST_RELAY_NAMES = ['hook-relay', 'browser-relay'] as const
export type GuestRelayName = (typeof GUEST_RELAY_NAMES)[number]

/** Tasks that run once and work on the user's files or accounts, so a second run is not always safe. */
export const GUEST_TASK_NAMES = [
  'codex-config-sync',
  'opencode-text-task',
  'opencode-reader-check'
] as const
export type GuestTaskName = (typeof GUEST_TASK_NAMES)[number]

/** Answers database requests on stdin; `opencode-reader-check` proves first that it works on a host. */
export const GUEST_READER_NAME = 'opencode-sqlite-reader'

/** Helpers the program contains; each runs in place of its Node bundle. */
export const GUEST_HELPER_NAMES = [
  ...GUEST_RELAY_NAMES,
  ...GUEST_TASK_NAMES,
  GUEST_READER_NAME
] as const
export type GuestHelperName = (typeof GUEST_HELPER_NAMES)[number]

/** The rollout switch of each helper; one download serves them all. */
export const GUEST_HELPER_SWITCHES = {
  'hook-relay': 'guest-helpers',
  'browser-relay': 'guest-helpers',
  'codex-config-sync': 'guest-data-helpers',
  'opencode-text-task': 'guest-data-helpers',
  'opencode-reader-check': 'guest-data-helpers',
  [GUEST_READER_NAME]: 'guest-data-helpers'
} as const satisfies Record<GuestHelperName, string>
export type GuestHelpersSwitch = (typeof GUEST_HELPER_SWITCHES)[GuestHelperName]

/** Printed by the program right before a task's own code: from here on it may have changed something. */
export const GUEST_TASK_RUNNING = 'ORCA-GUEST-TASK-RUNNING'

/** What `--identity` prints, so a host never runs another version's or platform's program. */
export function guestHelpersIdentity(appVersion: string): string {
  return `${appVersion} ${GUEST_HELPERS_TARGET}`
}
