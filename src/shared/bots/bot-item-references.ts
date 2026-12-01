// An agent points at a piece of its tracked work with a Markdown link to `item:<number>`. Orca keeps
// a link only where it can open that item and leaves its words alone everywhere else.

const ITEM_LINK = /\[([^[\]\n]{1,1000})\]\(item:([1-9]\d{0,9})\)/g

/** The link an agent writes for an item, its title as the words. */
export function botItemReference(title: string, number: number): string {
  const words = title.replace(/[[\]]/g, (bracket) => (bracket === '[' ? '(' : ')')).trim()
  return `[${words || `#${number}`}](item:${number})`
}

/** The item number an `item:<number>` link target names, else null. */
export function botItemReferenceNumber(target: string | null | undefined): number | null {
  const match = /^item:([1-9]\d{0,9})$/.exec(target ?? '')
  return match ? Number(match[1]) : null
}

/** `text` with each item link kept where `keep` takes its number and its words alone elsewhere. */
export function resolveBotItemReferences(text: string, keep: (number: number) => boolean): string {
  if (!text.includes('](item:')) {
    return text
  }
  return text.replace(ITEM_LINK, (link, words: string, digits: string) =>
    keep(Number(digits)) ? link : words
  )
}
