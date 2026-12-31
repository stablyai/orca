/** Why Orca couldn't check a terminal or chat before a move. Telemetry sends these as they are. */
export const WSL_MOVE_UNVERIFIABLE_REASON_VALUES = [
  /** The list of running terminals, or the chats, didn't answer in time. */
  'list_silent',
  'chats_unread',
  /** The distro's process list failed or was cut off, or the distro still reads as stopped. */
  'distro_unread',
  /** Windows didn't say what the terminal runs, and there was no distro to ask. */
  'process_unread',
  'output_size',
  /** Runs, but Orca's own list lacks it. */
  'unlisted',
  'starting',
  /** These last as long as the terminal: a shell Orca doesn't know, no tab, one key for two. */
  'no_shell',
  'no_pane',
  'shared_key',
  /** Checked: only OpenCode's background service still runs. Here, as older builds drop unknown causes. */
  'opencode_service'
] as const

export type WslMoveUnverifiableReason = (typeof WSL_MOVE_UNVERIFIABLE_REASON_VALUES)[number]

/** Whose project already has the folder on the host. Telemetry sends these as they are. */
export const WSL_MOVE_PATH_CONFLICT_WITH_VALUES = ['moved_by_this_orca', 'other'] as const

export type WslMovePathConflictWith = (typeof WSL_MOVE_PATH_CONFLICT_WITH_VALUES)[number]

/** What a hold of the bridge says beside its reason. */
export type WslBridgeHoldDetails = {
  unverifiable?: WslMoveUnverifiableReason[]
  conflictWith?: WslMovePathConflictWith[]
}

/** Saved causes without a newer build's reasons, which must not cost the record or the others. */
export function knownWslMoveCauses(
  saved: Readonly<Record<string, unknown>>
): Record<string, WslMoveUnverifiableReason> {
  return Object.fromEntries(
    Object.entries(saved).flatMap(([id, cause]) => {
      const known = WSL_MOVE_UNVERIFIABLE_REASON_VALUES.find((reason) => reason === cause)
      return known ? [[id, known]] : []
    })
  )
}

type WithCauses = { causes?: Readonly<Record<string, WslMoveUnverifiableReason>> }

export function wslMoveUnverifiableReasons(
  blockers: readonly WithCauses[] | undefined
): WslMoveUnverifiableReason[] {
  const found = new Set((blockers ?? []).flatMap(({ causes }) => Object.values(causes ?? {})))
  return WSL_MOVE_UNVERIFIABLE_REASON_VALUES.filter((reason) => found.has(reason))
}

export function wslMovePathConflictsWith(
  refused: readonly { conflictWith?: WslMovePathConflictWith }[] | undefined
): WslMovePathConflictWith[] {
  const found = new Set(refused?.map(({ conflictWith }) => conflictWith))
  return WSL_MOVE_PATH_CONFLICT_WITH_VALUES.filter((value) => found.has(value))
}
