import type { Tab } from './tab-types'

type SortableTab = Pick<Tab, 'id' | 'label' | 'customLabel' | 'isPinned'>

// Why: agent tabs prefix a changing status glyph to the title; ignoring it keeps the order from jumping.
function sortKey(tab: SortableTab): string {
  const title = (tab.customLabel?.trim() || tab.label).trim()
  return title.replace(/^[^\p{L}\p{N}]+/u, '')
}

export function compareTabTitles(a: SortableTab, b: SortableTab): number {
  return sortKey(a).localeCompare(sortKey(b), undefined, { numeric: true, sensitivity: 'base' })
}

/** Pinned tabs stay ahead of unpinned ones; ties and unknown ids keep their stored order. */
export function sortTabOrderAlphabetically(
  tabOrder: readonly string[],
  tabs: readonly SortableTab[]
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
      compareTabTitles(a.tab, b.tab) ||
      a.index - b.index
  )
  return [...known.map((entry) => entry.id), ...unknown]
}
