/** `--list-models` names a built-in model only by its display name; chats list and accept its key,
 *  labelled `<name>[ (default)]`. A name several models share stays unresolved. */
export function qoderCnModelKey(
  name: string,
  listed: readonly { id: string; label: string }[]
): string | null {
  const named = listed.filter(({ label }) => label === name || label === `${name} (default)`)
  return named.length === 1 ? named[0].id : null
}
