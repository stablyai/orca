/** One palette for tab colors and cluster colors; null is the tab-only "None" option. */
export const TAB_COLOR_PALETTE = [
  {
    value: null,
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.20baa43c05',
    label: 'None'
  },
  {
    value: '#3b82f6',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.cb3eadefd2',
    label: 'Blue'
  },
  {
    value: '#a855f7',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.c2d8b0991f',
    label: 'Purple'
  },
  {
    value: '#ec4899',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.03cf6dab1a',
    label: 'Pink'
  },
  {
    value: '#ef4444',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.620aec6729',
    label: 'Red'
  },
  {
    value: '#f97316',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.a47629b3cf',
    label: 'Orange'
  },
  {
    value: '#eab308',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.69682e2ce4',
    label: 'Yellow'
  },
  {
    value: '#22c55e',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.be905e9b0a',
    label: 'Green'
  },
  {
    value: '#14b8a6',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.845576bed1',
    label: 'Teal'
  },
  {
    value: '#9ca3af',
    labelKey: 'auto.components.tab.bar.SortableTabContextMenu.7703990447',
    label: 'Gray'
  }
] as const

export const TAB_CLUSTER_COLORS = TAB_COLOR_PALETTE.flatMap((entry) =>
  entry.value === null ? [] : [entry.value]
)
