import type { Tab } from './tab-types'

export type SortableTab = Pick<Tab, 'id' | 'label' | 'customLabel' | 'isPinned'> &
  Partial<Pick<Tab, 'entityId' | 'contentType'>>

// Why: agent tabs prefix a changing status glyph to the title; ignoring it keeps the order from jumping.
function sortKey(tab: SortableTab, resolveTitle?: TitleResolver): string {
  const title = (resolveTitle?.(tab) ?? (tab.customLabel?.trim() || tab.label)).trim()
  return title.replace(/^[^\p{L}\p{N}]+/u, '')
}

/** Lets a caller sort by the title the tab strip draws, which can differ from the stored label. */
export type TitleResolver = (tab: SortableTab) => string

export function compareTabTitles(
  a: SortableTab,
  b: SortableTab,
  resolveTitle?: TitleResolver
): number {
  return sortKey(a, resolveTitle).localeCompare(sortKey(b, resolveTitle), undefined, {
    numeric: true,
    sensitivity: 'base'
  })
}

/** Pinned tabs stay ahead of unpinned ones; ties and unknown ids keep their stored order. */
export function sortTabOrderAlphabetically(
  tabOrder: readonly string[],
  tabs: readonly SortableTab[],
  resolveTitle?: TitleResolver
): string[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const known: { id: string; tab: SortableTab; index: number }[] = []
  const unknown: string[] = []
  tabOrder.forEach((id, index) => {
    const tab = byId.get(id)
    if (tab) {
      known.push({ id, tab, index })
    } else {
      unknown.push(id)
    }
  })
  known.sort(
    (a, b) =>
      Number(b.tab.isPinned === true) - Number(a.tab.isPinned === true) ||
      compareTabTitles(a.tab, b.tab, resolveTitle) ||
      a.index - b.index
  )
  return [...known.map((entry) => entry.id), ...unknown]
}
