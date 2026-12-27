/** The Bun program that runs Orca's helpers on a WSL distro or SSH host, which may have no Node. */
export const GUEST_HELPERS_PROGRAM = 'orca-guest-helpers'
export const GUEST_HELPERS_TARGET = 'linux-x64-glibc'
export const GUEST_HELPERS_ASSET = `${GUEST_HELPERS_PROGRAM}-${GUEST_HELPERS_TARGET}`

/** Long-lived relays: they say when they are ready, and can be started again at any time. */
export const GUEST_RELAY_NAMES = ['hook-relay', 'browser-relay'] as const
export type GuestRelayName = (typeof GUEST_RELAY_NAMES)[number]

/** Tasks that run once and work on the user's files or accounts, so a second run is not always safe. */
const GUEST_PLAIN_TASK_NAMES = [
  'codex-config-sync',
  'opencode-text-task',
  'opencode-reader-check'
] as const
/** Tasks that move conversations: two may never overlap, so each run holds a claim file on its host. */
const GUEST_HISTORY_TASK_NAMES = ['codex-history', 'claude-profile'] as const
export type GuestHistoryTaskName = (typeof GUEST_HISTORY_TASK_NAMES)[number]
export const GUEST_TASK_NAMES = [...GUEST_PLAIN_TASK_NAMES, ...GUEST_HISTORY_TASK_NAMES] as const
export type GuestTaskName = (typeof GUEST_TASK_NAMES)[number]

export function isGuestHistoryTask(task: GuestTaskName): task is GuestHistoryTaskName {
  return GUEST_HISTORY_TASK_NAMES.some((name) => name === task)
}

/** Tasks whose repeat costs something, such as a second model request; their claim says whether one began. */
export const GUEST_CLAIMED_TASK_NAMES = [...GUEST_HISTORY_TASK_NAMES, 'opencode-text-task'] as const
export type GuestClaimedTaskName = (typeof GUEST_CLAIMED_TASK_NAMES)[number]

export function isGuestClaimedTask(task: GuestTaskName): task is GuestClaimedTaskName {
  return GUEST_CLAIMED_TASK_NAMES.some((name) => name === task)
}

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
  [GUEST_READER_NAME]: 'guest-data-helpers',
  'codex-history': 'guest-history-helpers',
  'claude-profile': 'guest-history-helpers'
} as const satisfies Record<GuestHelperName, string>
export type GuestHelpersSwitch = (typeof GUEST_HELPER_SWITCHES)[GuestHelperName]

/** Printed by the program right before a task's own code: from here on it may have changed something. */
export const GUEST_TASK_RUNNING = 'ORCA-GUEST-TASK-RUNNING'

/** Names a claimed run's file; the program adds this suffix right before the task's own code, a text right before its prompt. */
export const GUEST_RUN_CLAIM_ENV = 'ORCA_GUEST_RUN_CLAIM'
export const GUEST_RUN_BEGAN_SUFFIX = '.began'
/** The run could not take or mark its claim, so its own code never ran. */
export const GUEST_RUN_REFUSED_EXIT_CODE = 71

/** What `--identity` prints, so a host never runs another version's or platform's program. */
export function guestHelpersIdentity(appVersion: string): string {
  return `${appVersion} ${GUEST_HELPERS_TARGET}`
}
