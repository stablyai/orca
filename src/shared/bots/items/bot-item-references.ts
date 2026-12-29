// The link an agent writes to an item (`[words](item:<n>)`), and the number a link target names. What
// becomes of those links before text leaves (connector-contract item-links.ts) is decided in main.

const ITEM_TARGET = /^item:([1-9]\d{0,9})$/

/** The link an agent writes for an item: its title on one line as the words. `url`: an item elsewhere,
 *  whose number means another item here. */
export function botItemReference(title: string, number: number, url = `item:${number}`): string {
  const words = title
    .replace(/[[\]]/g, (bracket) => (bracket === '[' ? '(' : ')'))
    // A backslash would escape what follows it, even the link's closing bracket.
    .replace(/\\/g, '\\\\')
    .replace(/\s+/g, ' ')
    .trim()
  return `[${words || `#${number}`}](${url})`
}

/** The item number an `item:<number>` link target names, else null. */
export function botItemReferenceNumber(target: string | null | undefined): number | null {
  const match = ITEM_TARGET.exec(target ?? '')
  return match ? Number(match[1]) : null
}
