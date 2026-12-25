// Every person's Activity marks in the UI state: the owner's three pane-keyed fields and each workspace
// teammate's own slot (`teammateActivityMarks`). Every pane-key rewrite (remap, move, rekey) runs
// through here, so a teammate's marks follow their panes exactly as the owner's do.
import type { PersistedUIState } from '../../orca-profiles/persisted-ui-state-types'
import { ACTIVITY_MARK_FIELDS, type ActivityMarkField } from './activity-mark-patch'

export type PersonActivityMarks = Partial<Record<ActivityMarkField, Record<string, number>>>

function ownersOf(ui: PersistedUIState): PersonActivityMarks {
  const marks: PersonActivityMarks = {}
  for (const field of ACTIVITY_MARK_FIELDS) {
    if (ui[field] !== undefined) {
      marks[field] = ui[field]
    }
  }
  return marks
}

const sameMarks = (left: PersonActivityMarks, right: PersonActivityMarks): boolean =>
  ACTIVITY_MARK_FIELDS.every((field) => left[field] === right[field])

/**
 * `rewrite` applied to each person's marks; it returns its input's records as they were when it changes
 * nothing. The same `ui` when no one's marks changed.
 */
export function rewriteEveryPersonsActivityMarks(
  ui: PersistedUIState,
  rewrite: (marks: PersonActivityMarks) => PersonActivityMarks
): PersistedUIState {
  const owners = ownersOf(ui)
  const nextOwners = rewrite(owners)
  let next = sameMarks(owners, nextOwners) ? ui : { ...ui, ...nextOwners }
  const slots = ui.teammateActivityMarks
  let nextSlots: typeof slots
  for (const [accountId, slot] of Object.entries(slots ?? {})) {
    // A hand-edited or malformed slot is left as it is rather than failing the profile's load.
    if (!slot || typeof slot !== 'object') {
      continue
    }
    const rewritten = rewrite(slot)
    if (!sameMarks(slot, rewritten)) {
      nextSlots = { ...(nextSlots ?? slots), [accountId]: rewritten }
    }
  }
  if (nextSlots) {
    next = { ...next, teammateActivityMarks: nextSlots }
  }
  return next
}
