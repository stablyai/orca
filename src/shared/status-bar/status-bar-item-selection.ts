import type { StatusBarItem } from '../ui-chrome/ui-chrome-types'

export function setStatusBarItemEnabled(
  items: StatusBarItem[],
  item: StatusBarItem,
  enabled: boolean
): StatusBarItem[] {
  if (items.includes(item) === enabled) {
    return items
  }
  return enabled ? [...items, item] : items.filter((current) => current !== item)
}
