// A person a connector names: the cloud sends a guest's or external person's name with an English
// label fused in ("Kelvin (guest)"), and, from a newer cloud, their plain name and standing apart.
// Each platform supplies the translated suffixes; this only picks which to show.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export type PersonStanding = 'guest' | 'external'

/** Absent, or unknown to this build, reads as no standing; a bad value never voids its record. */
export const PersonStandingSchema = lazyZodSchema(() =>
  z.enum(['guest', 'external']).optional().catch(undefined)
)
/** The name without its label; bounded like the other connector names, else dropped. */
export const PersonPlainNameSchema = lazyZodSchema(() =>
  z.string().min(1).max(200).optional().catch(undefined)
)

/** A guest or external person, from a cloud that sends it, and their name without the label; `name`
 *  keeps the labelled English for older readers. Spread into a person's schema. */
export const personStandingShape = {
  standing: PersonStandingSchema,
  plainName: PersonPlainNameSchema
}

export type StructuredPersonName = {
  id: string
  name: string
  handle?: string
  standing?: PersonStanding
  plainName?: string
}

/** The words after a plain name, per standing, in the reader's language: e.g. " (guest)". */
export type PersonSuffixes = Readonly<Record<PersonStanding, string>>

/** The pair only when both came: an older cloud or a bad value shows the stored name as it is. */
export function connectorPersonName(
  person: StructuredPersonName,
  suffixes: PersonSuffixes
): string {
  return person.standing && person.plainName
    ? person.plainName + suffixes[person.standing]
    : person.name || person.handle || person.id
}

/** The same name in two parts, so a one-line row can shorten the name and keep the label whole.
 *  `label` is empty for a person without both halves, a role or an app. */
export function connectorPersonParts(
  person: StructuredPersonName,
  suffixes: PersonSuffixes
): { name: string; label: string } {
  return person.standing && person.plainName
    ? { name: person.plainName, label: suffixes[person.standing] }
    : { name: person.name || person.handle || person.id, label: '' }
}

/** The standing and plain name to keep with a person, both or neither. */
export function personStandingFields(
  person: Pick<StructuredPersonName, 'standing' | 'plainName'>
): Pick<StructuredPersonName, 'standing' | 'plainName'> {
  return person.standing && person.plainName
    ? { standing: person.standing, plainName: person.plainName }
    : {}
}
